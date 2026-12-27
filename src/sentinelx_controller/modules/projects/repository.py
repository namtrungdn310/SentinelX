"""Repository for project persistence operations."""

import uuid
from collections.abc import Sequence
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from sentinelx_controller.modules.projects.models import ProjectModel


class ProjectRepository:
    """Handle database queries for Project entity."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(
        self,
        name: str,
        description: str | None = None,
        project_id: uuid.UUID | None = None,
        lb_config: dict[str, Any] | None = None,
        lb_endpoint: str | None = None,
    ) -> ProjectModel:
        """Create a new Project record in database."""
        project = ProjectModel(
            id=project_id or uuid.uuid4(),
            name=name.strip(),
            description=description.strip() if description else None,
            lb_config=lb_config or {},
            lb_endpoint=lb_endpoint,
        )
        self._session.add(project)
        await self._session.flush()
        return project

    async def save(self, project: ProjectModel) -> ProjectModel:
        """Flush updates on an existing Project record."""
        await self._session.flush()
        return project

    async def lock(self, project_id: uuid.UUID) -> ProjectModel | None:
        return (
            await self._session.execute(
                select(ProjectModel)
                .where(ProjectModel.id == project_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()

    async def endpoint_owner(self, endpoint: str) -> ProjectModel | None:
        return (
            await self._session.execute(
                select(ProjectModel).where(ProjectModel.lb_endpoint == endpoint)
            )
        ).scalar_one_or_none()

    async def commit(self) -> None:
        await self._session.commit()

    async def get_by_id(self, project_id: uuid.UUID) -> ProjectModel | None:
        """Get a Project by its UUID."""
        stmt = select(ProjectModel).where(ProjectModel.id == project_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def get_by_name(self, name: str) -> ProjectModel | None:
        """Get a Project by its unique name."""
        stmt = select(ProjectModel).where(ProjectModel.name == name.strip())
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def list_all(self) -> Sequence[ProjectModel]:
        """Get list of all projects ordered by creation time."""
        stmt = select(ProjectModel).order_by(ProjectModel.created_at.desc())
        result = await self._session.execute(stmt)
        return result.scalars().all()
