"""API router for node endpoints."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response, status

from sentinelx_common.contracts.agents import (
    AgentEnrollRequest,
    AgentEnrollResponse,
    EnrollmentTokenCreateRequest,
    EnrollmentTokenResponse,
    HeartbeatRequest,
    HeartbeatResponse,
)
from sentinelx_common.contracts.nodes import (
    NodeProvisionRequest,
    NodeProvisionResponse,
    NodeRegisterRequest,
    NodeResponse,
    NodeUpdateRequest,
)
from sentinelx_common.contracts.projects import (
    ProjectSettingsResponse,
    ProjectSettingsUpdateRequest,
)
from sentinelx_controller.infrastructure.realtime.publisher import (
    CommittedPublisher,
    get_publisher,
    notify_change,
)
from sentinelx_controller.modules.defense.router import get_defense_service
from sentinelx_controller.modules.defense.service import DefenseService
from sentinelx_controller.modules.nodes.dependencies import get_node_service
from sentinelx_controller.modules.nodes.service import NodeService
from sentinelx_controller.modules.projects.lb_coordinator import ProjectLBCoordinator
from sentinelx_controller.modules.projects.router import get_project_service
from sentinelx_controller.modules.projects.service import ProjectService
from sentinelx_controller.modules.recovery.router import get_recovery_service
from sentinelx_controller.modules.recovery.service import RecoveryService

router = APIRouter(prefix="/nodes", tags=["nodes"])
settings_router = APIRouter(tags=["settings"])


@router.post(
    "",
    response_model=NodeResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Register a new node into a project",
    dependencies=[Depends(notify_change("inventory"))],
)
async def register_node(
    raw_request: Request,
    request: NodeRegisterRequest,
    service: Annotated[NodeService, Depends(get_node_service)],
    project_service: Annotated[ProjectService, Depends(get_project_service)],
) -> NodeResponse:
    created = await service.register_node(request)
    if created.lb_role == "lb_backend":
        coordinator = ProjectLBCoordinator(
            project_service=project_service,
            node_service=service,
            lb_admin_token=raw_request.app.state.settings.lb_admin_token,
            default_lb_url=raw_request.app.state.settings.default_lb_url,
        )
        await coordinator.sync_project_lb(created.project_id)
    return created


@router.post(
    "/provision",
    response_model=NodeProvisionResponse,
    status_code=201,
    dependencies=[Depends(notify_change("inventory"))],
)
async def provision_node(
    request: NodeProvisionRequest,
    response: Response,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> NodeProvisionResponse:
    response.headers["Cache-Control"] = "no-store"
    return await service.provision_node(request)


@router.patch(
    "/{node_id}",
    response_model=NodeResponse,
    summary="Update node metadata or Load Balancer backend settings",
)
async def update_node(
    publisher: Annotated[CommittedPublisher, Depends(get_publisher)],
    node_id: str,
    raw_request: Request,
    request: NodeUpdateRequest,
    service: Annotated[NodeService, Depends(get_node_service)],
    project_service: Annotated[ProjectService, Depends(get_project_service)],
) -> NodeResponse:
    updated = await service.update_node(node_id, request)
    if any(field.startswith("lb_") for field in request.model_fields_set):
        publisher.administration(
            updated.project_id, "Đã lưu cấu hình máy chủ trong nhóm LB", node_id
        )
    if request.model_fields_set - {"display_name"}:
        publisher.changed("inventory")
    if request.model_fields_set <= {"display_name", "os_info"}:
        return updated
    coordinator = ProjectLBCoordinator(
        project_service=project_service,
        node_service=service,
        lb_admin_token=raw_request.app.state.settings.lb_admin_token,
        default_lb_url=raw_request.app.state.settings.default_lb_url,
    )
    await coordinator.sync_project_lb(updated.project_id)
    return updated


@router.delete(
    "/{node_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a registered node and sync project Load Balancer pool",
    dependencies=[Depends(notify_change("inventory"))],
)
async def delete_node(
    node_id: str,
    raw_request: Request,
    service: Annotated[NodeService, Depends(get_node_service)],
    project_service: Annotated[ProjectService, Depends(get_project_service)],
) -> None:
    deleted = await service.delete_node(node_id)
    if deleted.lb_role == "lb_backend":
        coordinator = ProjectLBCoordinator(
            project_service=project_service,
            node_service=service,
            lb_admin_token=raw_request.app.state.settings.lb_admin_token,
            default_lb_url=raw_request.app.state.settings.default_lb_url,
        )
        await coordinator.sync_project_lb(deleted.project_id)


@router.post(
    "/enroll",
    response_model=AgentEnrollResponse,
    status_code=status.HTTP_200_OK,
    summary="Enroll an Agent using an enrollment token",
)
async def enroll_agent(
    request: AgentEnrollRequest,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> AgentEnrollResponse:
    return await service.enroll_agent(request)


@router.post(
    "/heartbeat",
    response_model=HeartbeatResponse,
    status_code=status.HTTP_200_OK,
    summary="Process agent heartbeat and update node liveness",
)
async def process_heartbeat(
    request: HeartbeatRequest,
    service: Annotated[NodeService, Depends(get_node_service)],
    defense_service: Annotated[DefenseService, Depends(get_defense_service)],
    recovery_service: Annotated[RecoveryService, Depends(get_recovery_service)],
) -> HeartbeatResponse:
    # Authenticate before scanning recovery state or claiming commands.
    response = await service.process_heartbeat(request)
    try:
        node_uuid = uuid.UUID(request.node_id)
        await recovery_service.scan_and_revert_expired_actions(node_uuid)
        commands = (
            await defense_service.get_pending_commands_for_node(
                node_uuid, request.supported_actions
            )
            if request.command_protocol_version == 2
            else []
        )
    except ValueError:
        commands = []
    return response.model_copy(update={"commands": commands})


@router.get(
    "",
    response_model=list[NodeResponse],
    summary="List nodes (optional filter by project_id)",
)
async def list_nodes(
    service: Annotated[NodeService, Depends(get_node_service)],
    project_id: Annotated[str | None, Query(description="Filter nodes by project UUID")] = None,
) -> list[NodeResponse]:
    return await service.list_nodes(project_id_str=project_id)


@router.get(
    "/{node_id}",
    response_model=NodeResponse,
    summary="Get node details by ID",
)
async def get_node(
    node_id: str,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> NodeResponse:
    return await service.get_node(node_id)


@router.post(
    "/{node_id}/enrollment-tokens",
    response_model=EnrollmentTokenResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create an enrollment token for a node",
)
async def create_enrollment_token(
    node_id: str,
    request: EnrollmentTokenCreateRequest,
    response: Response,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> EnrollmentTokenResponse:
    response.headers["Cache-Control"] = "no-store"
    return await service.create_enrollment_token(node_id, request)


@router.get(
    "/{node_id}/enrollment-tokens",
    response_model=list[EnrollmentTokenResponse],
    summary="List enrollment tokens issued for a node",
)
async def list_enrollment_tokens(
    node_id: str,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> list[EnrollmentTokenResponse]:
    return await service.list_enrollment_tokens(node_id)


@router.post(
    "/{node_id}/enrollment-tokens/{token_id}/revoke",
    response_model=EnrollmentTokenResponse,
    summary="Revoke an active enrollment token",
)
async def revoke_enrollment_token(
    node_id: str,
    token_id: str,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> EnrollmentTokenResponse:
    return await service.revoke_enrollment_token(node_id, token_id)


@settings_router.get(
    "/projects/{project_id}/settings",
    response_model=ProjectSettingsResponse,
    summary="Get telemetry profile settings for a project",
)
async def get_project_settings(
    project_id: str,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> ProjectSettingsResponse:
    return await service.get_project_settings(project_id)


@settings_router.put(
    "/projects/{project_id}/settings",
    response_model=ProjectSettingsResponse,
    summary="Update telemetry profile settings for all nodes in a project",
    dependencies=[Depends(notify_change("settings"))],
)
async def update_project_settings(
    publisher: Annotated[CommittedPublisher, Depends(get_publisher)],
    project_id: str,
    request: ProjectSettingsUpdateRequest,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> ProjectSettingsResponse:
    result = await service.update_project_settings(project_id, request)
    _record_profile(publisher, result)
    return result


@settings_router.put(
    "/nodes/{node_id}/settings",
    response_model=ProjectSettingsResponse,
    summary="Update telemetry profile settings for a specific node",
    dependencies=[Depends(notify_change("settings"))],
)
async def update_node_settings(
    publisher: Annotated[CommittedPublisher, Depends(get_publisher)],
    node_id: str,
    request: ProjectSettingsUpdateRequest,
    service: Annotated[NodeService, Depends(get_node_service)],
) -> ProjectSettingsResponse:
    result = await service.update_node_settings(node_id, request)
    _record_profile(publisher, result)
    return result


def _record_profile(publisher: CommittedPublisher, result: ProjectSettingsResponse) -> None:
    profiles = {
        "balanced": "Cân bằng",
        "high_sensitivity": "Độ nhạy cao",
        "resource_saving": "Tiết kiệm tài nguyên",
    }
    publisher.administration(
        result.project_id,
        f"Đã lưu chế độ thu thập · {profiles[result.active_profile]}",
        result.node_id,
    )
