"""Queue realtime delivery after the function-scoped DB transaction has committed."""

import logging
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import BackgroundTasks, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from sentinelx_common.contracts.realtime import RealtimeEventType, RealtimeMessage
from sentinelx_controller.infrastructure.database.session import get_db_session
from sentinelx_controller.infrastructure.realtime import get_realtime_hub
from sentinelx_controller.infrastructure.realtime.activity import record_activity
from sentinelx_controller.infrastructure.realtime.hub import RealtimeHub

logger = logging.getLogger(__name__)


DashboardScope = Literal["inventory", "settings", "policies", "incidents", "lb"]


class CommittedPublisher:
    """Failed dependency commits discard response tasks; REST history is durable truth.

    This is best-effort realtime delivery, not a persistent outbox.
    """

    def __init__(self, tasks: BackgroundTasks, hub: RealtimeHub, session: AsyncSession) -> None:
        self._tasks, self._hub = tasks, hub
        self._session = session

    def enqueue(self, message: RealtimeMessage) -> None:
        record_activity(self._session, message)
        self._tasks.add_task(self._send, message)

    def administration(self, project_id: str, message: str, node_id: str | None = None) -> None:
        """Record a human-readable change, never the operator's request body."""
        self.enqueue(
            RealtimeMessage(
                event=RealtimeEventType.ADMIN_ACTION.value,
                data={
                    "id": str(uuid4()),
                    "project_id": project_id,
                    "node_id": node_id,
                    "message": message,
                },
                timestamp=datetime.now(UTC),
            )
        )

    def changed(self, scope: DashboardScope) -> None:
        # A hint to reread authoritative data. Never publish a request body or token.
        self.enqueue(
            RealtimeMessage(
                event=RealtimeEventType.DASHBOARD_CHANGED.value,
                data={"scope": scope},
                timestamp=datetime.now(UTC),
            )
        )

    async def _send(self, message: RealtimeMessage) -> None:
        try:
            await self._hub.broadcast(message)
        except Exception:
            logger.exception("Realtime delivery failed after commit; query REST history to recover")


def get_publisher(
    tasks: BackgroundTasks,
    hub: Annotated[RealtimeHub, Depends(get_realtime_hub)],
    session: Annotated[AsyncSession, Depends(get_db_session, scope="function")],
) -> CommittedPublisher:
    return CommittedPublisher(tasks, hub, session)


def notify_change(scope: DashboardScope) -> Callable[..., None]:
    """Queue one invalidation for a successful write on a function-scoped transaction."""

    def notify(publisher: Annotated[CommittedPublisher, Depends(get_publisher)]) -> None:
        publisher.changed(scope)

    return notify
