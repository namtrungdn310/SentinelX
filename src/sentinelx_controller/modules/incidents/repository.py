"""Database repository for persisting and querying security incidents."""

import uuid
from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from sentinelx_controller.infrastructure.database.locking import lock_node_transaction
from sentinelx_controller.modules.incidents.models import IncidentModel


class IncidentRepository:
    """Data access layer for incidents table."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_node(self, node_id: uuid.UUID) -> None:
        await lock_node_transaction(self._session, node_id)

    async def create(self, incident: IncidentModel) -> IncidentModel:
        """Thêm mới một sự cố vào database."""
        self._session.add(incident)
        await self._session.flush()
        return incident

    async def save(self, incident: IncidentModel) -> IncidentModel:
        """Cập nhật trạng thái sự cố."""
        await self._session.flush()
        return incident

    async def delete_resolved(self, project_id: uuid.UUID, ids: set[uuid.UUID]) -> int:
        result = await self._session.execute(
            delete(IncidentModel)
            .where(
                IncidentModel.project_id == project_id,
                IncidentModel.id.in_(ids),
                IncidentModel.status == "RESOLVED",
            )
            .returning(IncidentModel.id)
        )
        return len(result.all())

    async def delete(self, incident: IncidentModel) -> None:
        """Xóa bản ghi sự cố khỏi database."""
        await self._session.delete(incident)
        await self._session.flush()

    async def get_by_id(self, incident_id: uuid.UUID) -> IncidentModel | None:
        """Tìm sự cố theo UUID."""
        stmt = select(IncidentModel).where(IncidentModel.id == incident_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def find_active_incident(
        self,
        project_id: uuid.UUID,
        since: datetime,
        *,
        node_id: uuid.UUID | None = None,
        correlation_key: str | None = None,
    ) -> IncidentModel | None:
        """Tìm sự cố đang mở (DETECTED hoặc MITIGATING) gần nhất trong project."""
        stmt = (
            select(IncidentModel)
            .where(
                IncidentModel.project_id == project_id,
                IncidentModel.status.in_(["DETECTED", "MITIGATING"]),
            )
            .order_by(IncidentModel.started_at.desc())
            .limit(1)
        )
        if node_id is not None:
            stmt = stmt.where(
                IncidentModel.node_id == node_id, IncidentModel.correlation_key == correlation_key
            )
        else:
            stmt = stmt.where(IncidentModel.started_at >= since)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def find_recently_closed_incident(
        self,
        project_id: uuid.UUID,
        since: datetime,
        *,
        node_id: uuid.UUID | None = None,
        correlation_key: str | None = None,
    ) -> IncidentModel | None:
        """Tìm sự cố đã đóng (RESOLVED/FALSE_POSITIVE) gần nhất theo ngữ cảnh."""
        stmt = (
            select(IncidentModel)
            .where(
                IncidentModel.project_id == project_id,
                IncidentModel.status.in_(["RESOLVED", "FALSE_POSITIVE"]),
                IncidentModel.resolved_at.is_not(None),
                IncidentModel.resolved_at >= since,
            )
            .order_by(IncidentModel.resolved_at.desc())
            .limit(1)
        )
        if node_id is not None:
            stmt = stmt.where(
                IncidentModel.node_id == node_id, IncidentModel.correlation_key == correlation_key
            )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def list_active_resource_incidents(
        self,
        project_id: uuid.UUID,
        node_id: uuid.UUID,
    ) -> list[IncidentModel]:
        """List open resource incidents for a node across all resource detectors."""
        stmt = (
            select(IncidentModel)
            .where(
                IncidentModel.project_id == project_id,
                IncidentModel.node_id == node_id,
                IncidentModel.status.in_(["DETECTED", "MITIGATING"]),
                IncidentModel.correlation_key.like("resource%"),
            )
            .order_by(IncidentModel.started_at.desc())
        )
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def query_incidents(
        self,
        project_id: uuid.UUID | None = None,
        node_id: uuid.UUID | None = None,
        status: str | None = None,
        severity: str | None = None,
        start_time: datetime | None = None,
        end_time: datetime | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[int, list[IncidentModel]]:
        """Truy vấn danh sách sự cố có lọc và phân trang."""
        stmt = select(IncidentModel)
        count_stmt = select(func.count()).select_from(IncidentModel)

        if project_id is not None:
            stmt = stmt.where(IncidentModel.project_id == project_id)
            count_stmt = count_stmt.where(IncidentModel.project_id == project_id)
        if node_id is not None:
            stmt = stmt.where(IncidentModel.node_id == node_id)
            count_stmt = count_stmt.where(IncidentModel.node_id == node_id)
        if status is not None:
            stmt = stmt.where(IncidentModel.status == status.upper())
            count_stmt = count_stmt.where(IncidentModel.status == status.upper())
        if severity is not None:
            stmt = stmt.where(IncidentModel.severity == severity.upper())
            count_stmt = count_stmt.where(IncidentModel.severity == severity.upper())
        if start_time is not None:
            stmt = stmt.where(IncidentModel.started_at >= start_time)
            count_stmt = count_stmt.where(IncidentModel.started_at >= start_time)
        if end_time is not None:
            stmt = stmt.where(IncidentModel.started_at <= end_time)
            count_stmt = count_stmt.where(IncidentModel.started_at <= end_time)

        total = (await self._session.execute(count_stmt)).scalar() or 0

        stmt = (
            stmt.order_by(
                IncidentModel.started_at.desc(),
                IncidentModel.id,
            )
            .limit(limit)
            .offset(offset)
        )
        result = await self._session.execute(stmt)
        return total, list(result.scalars().all())
