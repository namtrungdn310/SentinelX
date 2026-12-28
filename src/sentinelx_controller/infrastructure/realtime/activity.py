"""Project activity persisted alongside the change that produced it."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import JSON, DateTime, ForeignKey, Index, String, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from sentinelx_common.contracts.realtime import RealtimeMessage
from sentinelx_common.utils.time import ensure_utc
from sentinelx_controller.infrastructure.database.base import Base


class Activity(Base):
    __tablename__ = "project_activity"
    __table_args__ = (
        Index("ix_activity_project_time", "project_id", "occurred_at"),
        Index("ix_activity_node_time", "node_id", "occurred_at"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    project_id: Mapped[UUID | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    node_id: Mapped[UUID | None] = mapped_column(ForeignKey("nodes.id", ondelete="CASCADE"))
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    event: Mapped[str] = mapped_column(String(40))
    data: Mapped[dict[str, str]] = mapped_column(JSON)


# Never persist telemetry, capabilities, enrollment tokens or command payloads here.
_FIELDS = {
    "admin_action": ("id", "message"),
    "node_status": ("previous_status", "status"),
    "incident_alert": ("id", "title", "severity", "attacker_ip"),
    "incident_update": ("id", "title", "status", "severity", "attacker_ip", "defense_status"),
    "defense_action_created": (
        "id",
        "action_type",
        "target_ip",
        "status",
        "incident_id",
        "duration_seconds",
    ),
    "defense_action_updated": (
        "id",
        "action_type",
        "target_ip",
        "status",
        "incident_id",
        "duration_seconds",
    ),
    "defense_action_reverted": (
        "id",
        "action_type",
        "target_ip",
        "status",
        "incident_id",
        "duration_seconds",
    ),
    "recovery_completed": ("id", "defense_action_id", "incident_id"),
}


def record_activity(session: AsyncSession, message: RealtimeMessage) -> None:
    event, data = message.event, message.data
    if event not in _FIELDS:
        return
    if event == "node_status" and (
        not data.get("previous_status") or data["previous_status"] == data.get("status")
    ):
        return
    if event == "incident_update" and "event_count" in data:
        # A new detection in an existing incident already has its own journal entry.
        return
    project, node = data.get("project_id"), data.get("node_id")
    if not project and not node:
        return
    session.add(
        Activity(
            project_id=UUID(project) if project else None,
            node_id=UUID(node) if node else None,
            occurred_at=message.timestamp,
            event=event,
            data={
                key: str(data[key])
                for key in _FIELDS[event]
                if isinstance(data.get(key), str)
                or (key == "duration_seconds" and isinstance(data.get(key), int))
            },
        )
    )


async def recent_activity(
    session: AsyncSession,
    project_id: UUID,
    node_ids: list[UUID],
    limit: int,
    *,
    since: datetime | None = None,
    before: tuple[datetime, UUID] | None = None,
    node_id: UUID | None = None,
    journal: bool = False,
) -> list[RealtimeMessage]:
    # Defense actions are scoped by node, incidents may be project-wide.
    query = (
        select(Activity)
        .where(
            (Activity.project_id == project_id)
            | (Activity.project_id.is_(None) & Activity.node_id.in_(node_ids))
        )
        .order_by(Activity.occurred_at.desc(), Activity.id.desc())
        .limit(limit)
    )
    if node_id:
        query = query.where(Activity.node_id == node_id)
    if since:
        query = query.where(Activity.occurred_at >= since)
    if before:
        instant, key = before
        query = query.where(
            (Activity.occurred_at < instant)
            | ((Activity.occurred_at == instant) & (Activity.id < key))
        )
    records = await session.scalars(query)
    return [
        RealtimeMessage(
            event=row.event,
            timestamp=ensure_utc(row.occurred_at),
            data={
                **row.data,
                **({"record_id": str(row.id)} if journal else {}),
                "project_id": str(project_id),
                "node_id": str(row.node_id) if row.node_id else None,
            },
        )
        for row in records
    ]
