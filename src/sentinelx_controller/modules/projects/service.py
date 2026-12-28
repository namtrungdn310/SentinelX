"""Service layer for Project operations."""

import uuid

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError

from sentinelx_common.contracts.projects import (
    LBAlgorithmType,
    ProjectCreateRequest,
    ProjectLBConfigContract,
    ProjectResponse,
    ProjectUpdateRequest,
)
from sentinelx_common.utils.urls import canonical_endpoint
from sentinelx_controller.infrastructure.realtime.publisher import CommittedPublisher
from sentinelx_controller.modules.projects.models import ProjectModel
from sentinelx_controller.modules.projects.repository import ProjectRepository


class ProjectService:
    """Business logic for Project management."""

    def __init__(
        self,
        repository: ProjectRepository,
        default_lb_url: str | None = None,
        *,
        allow_custom_lb_urls: bool = False,
        publisher: CommittedPublisher | None = None,
    ) -> None:
        self._publisher = publisher
        self._allow_custom_lb_urls = allow_custom_lb_urls
        self._repo = repository
        self._default_lb_url = canonical_endpoint(default_lb_url) if default_lb_url else None

    def log_change(self, project_id: str, message: str, node_id: str | None = None) -> None:
        if self._publisher:
            self._publisher.administration(project_id, message, node_id)

    async def commit_changes(self) -> None:
        """Explicit operator boundary: desired state must commit before remote side effects."""
        await self._repo.commit()

    async def lock_lb(self, project_id: str) -> ProjectResponse:
        model = await self._repo.lock(self._parse_uuid(project_id))
        if model is None:
            raise HTTPException(404, "Project not found")
        return self._to_response(model)

    async def release_endpoint(self, project_id: str) -> None:
        model = await self._repo.lock(self._parse_uuid(project_id))
        if model is not None and not self._to_response(model).load_balancer.enabled:
            model.lb_endpoint = None
            await self._repo.save(model)

    def _check_lb_settings(
        self, config: ProjectLBConfigContract, current: ProjectLBConfigContract | None = None
    ) -> None:
        # Validate writes only so a legacy configuration can still be read and corrected.
        path = config.health_path
        if (
            not path.startswith("/")
            or path.startswith("//")
            or any(c in "\\#" or c.isspace() or ord(c) < 32 or ord(c) == 127 for c in path)
        ):
            raise HTTPException(422, "Đường dẫn kiểm tra phải có dạng /health.")
        if self._default_lb_url and not self._allow_custom_lb_urls:
            previous = current.lb_url if current else None
            if (config.lb_url or self._default_lb_url) != (previous or self._default_lb_url):
                raise HTTPException(403, "Địa chỉ bộ cân bằng tải do hệ thống quản lý.")

    async def _endpoint(
        self, config: ProjectLBConfigContract, project_id: uuid.UUID | None = None
    ) -> str | None:
        if not config.enabled:
            return None
        endpoint = config.lb_url or self._default_lb_url
        if endpoint is None:
            return None  # Incomplete desired config is visible as a sync error, never pushed.
        owner = await self._repo.endpoint_owner(endpoint)
        if owner is not None and owner.id != project_id:
            raise HTTPException(409, "LB endpoint already belongs to another project")
        return endpoint

    async def create_project(self, request: ProjectCreateRequest) -> ProjectResponse:
        """Create a new project and check for duplicate name."""
        name = request.name.strip()
        if not name:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Project name cannot be empty",
            )
        existing = await self._repo.get_by_name(name)
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Project with name '{name}' already exists",
            )

        lb_cfg = request.load_balancer or ProjectLBConfigContract()
        description = (
            request.description.strip() or None if request.description is not None else None
        )
        self._check_lb_settings(lb_cfg)
        endpoint = await self._endpoint(lb_cfg)
        try:
            model = await self._repo.create(
                name=name,
                description=description,
                lb_config=lb_cfg.model_dump(mode="json"),
                lb_endpoint=endpoint,
            )
        except IntegrityError as error:
            raise HTTPException(409, "Project name or LB endpoint is already in use") from error
        return self._to_response(model)

    async def update_project(
        self,
        project_id_str: str,
        request: ProjectUpdateRequest,
    ) -> ProjectResponse:
        """Update project name, description, or Load Balancer configuration."""
        p_uuid = self._parse_uuid(project_id_str)
        model = await self._repo.lock(p_uuid)
        if model is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Project '{project_id_str}' not found",
            )
        previous = self._to_response(model)
        if request.load_balancer is not None:
            current = previous.load_balancer
            expected = request.expected_load_balancer
            if expected is not None and expected != current:
                raise HTTPException(409, "Cấu hình cân bằng tải đã thay đổi. Hãy tải bản mới.")
            self._check_lb_settings(request.load_balancer, current)
        if request.name is not None:
            cleaned_name = request.name.strip()
            if not cleaned_name:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Project name cannot be empty",
                )
            if cleaned_name != model.name:
                duplicate = await self._repo.get_by_name(cleaned_name)
                if duplicate is not None and duplicate.id != model.id:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"Project with name '{cleaned_name}' already exists",
                    )
                model.name = cleaned_name
        if "description" in request.model_fields_set:
            model.description = (request.description or "").strip() or None
        if request.load_balancer is not None:
            endpoint = await self._endpoint(request.load_balancer, model.id)
            if model.lb_endpoint and endpoint and endpoint != model.lb_endpoint:
                raise HTTPException(
                    409, "Disable and synchronize the current LB before changing its endpoint"
                )
            if endpoint:
                model.lb_endpoint = endpoint
            existing_raw = getattr(model, "lb_config", None) or {}
            preserved_meta = (
                {k: v for k, v in existing_raw.items() if str(k).startswith("_")}
                if isinstance(existing_raw, dict)
                else {}
            )
            model.lb_config = {
                **request.load_balancer.model_dump(mode="json"),
                **preserved_meta,
            }

        try:
            saved = await self._repo.save(model)
        except IntegrityError as error:
            raise HTTPException(409, "Project name or LB endpoint is already in use") from error
        result = self._to_response(saved)
        if (previous.name, previous.description) != (result.name, result.description):
            self.log_change(result.project_id, "Đã cập nhật thông tin dự án")
        old, new = previous.load_balancer, result.load_balancer
        if new != old:
            changes = []
            if new.enabled != old.enabled:
                changes.append("bật LB" if new.enabled else "tắt LB")
            if new.algorithm != old.algorithm:
                algorithm = "Round Robin" if new.algorithm == "round_robin" else "Least In-Flight"
                changes.append(f"đổi thuật toán sang {algorithm}")
            summary = ", ".join(changes) or "cập nhật thông số LB"
            self.log_change(result.project_id, f"Đã lưu cấu hình · {summary}")
        return result

    async def get_telemetry_settings(self, project_id_str: str) -> dict[str, str] | None:
        """Read persisted project-level telemetry preset metadata."""
        p_uuid = self._parse_uuid(project_id_str)
        model = await self._repo.get_by_id(p_uuid)
        if model is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Project '{project_id_str}' not found",
            )
        raw_lb = getattr(model, "lb_config", None) or {}
        if not isinstance(raw_lb, dict):
            return None
        meta = raw_lb.get("_telemetry_settings")
        if isinstance(meta, dict):
            return {str(k): str(v) for k, v in meta.items() if isinstance(v, str)}
        return None

    async def save_telemetry_settings(
        self,
        project_id_str: str,
        settings_dict: dict[str, str],
    ) -> None:
        """Persist project-level telemetry preset metadata alongside LB config."""
        p_uuid = self._parse_uuid(project_id_str)
        model = await self._repo.lock(p_uuid)
        if model is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Project '{project_id_str}' not found",
            )
        raw_lb = dict(getattr(model, "lb_config", None) or {})
        raw_lb["_telemetry_settings"] = dict(settings_dict)
        model.lb_config = raw_lb
        await self._repo.save(model)

    async def update_lb_config(
        self,
        project_id_str: str,
        config: ProjectLBConfigContract,
    ) -> ProjectResponse:
        """Persist updated Load Balancer settings for a project."""
        return await self.update_project(
            project_id_str,
            ProjectUpdateRequest(load_balancer=config),
        )

    async def update_lb_algorithm(
        self,
        project_id_str: str,
        algorithm: LBAlgorithmType,
    ) -> ProjectResponse:
        """Update only the LB routing algorithm on a project."""
        current = await self.lock_lb(project_id_str)
        if not current.load_balancer.enabled:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Load Balancer is not enabled for this project",
            )
        updated_cfg = current.load_balancer.model_copy(update={"algorithm": algorithm})
        return await self.update_lb_config(project_id_str, updated_cfg)

    async def get_project(self, project_id_str: str) -> ProjectResponse:
        """Get project details by project ID."""
        p_uuid = self._parse_uuid(project_id_str)

        model = await self._repo.get_by_id(p_uuid)
        if model is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Project '{project_id_str}' not found",
            )
        return self._to_response(model)

    async def list_projects(self) -> list[ProjectResponse]:
        """List all projects."""
        projects = await self._repo.list_all()
        return [self._to_response(p) for p in projects]

    @staticmethod
    def _parse_uuid(project_id_str: str) -> uuid.UUID:
        try:
            return uuid.UUID(project_id_str)
        except ValueError as err:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid project UUID format",
            ) from err

    @staticmethod
    def _to_response(model: ProjectModel) -> ProjectResponse:
        raw_lb = getattr(model, "lb_config", None) or {}
        clean_lb = (
            {k: v for k, v in raw_lb.items() if not str(k).startswith("_")}
            if isinstance(raw_lb, dict)
            else {}
        )
        lb_cfg = (
            ProjectLBConfigContract.model_validate(clean_lb)
            if clean_lb
            else ProjectLBConfigContract()
        )
        return ProjectResponse(
            lb_endpoint=getattr(model, "lb_endpoint", None),
            project_id=str(model.id),
            name=model.name,
            description=model.description,
            load_balancer=lb_cfg,
            created_at=model.created_at,
        )
