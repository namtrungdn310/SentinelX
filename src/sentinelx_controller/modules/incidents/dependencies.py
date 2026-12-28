"""Dependency providers for IncidentService without circular router imports."""

from typing import Annotated

from fastapi import BackgroundTasks, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from sentinelx_controller.infrastructure.database.session import get_db_session
from sentinelx_controller.infrastructure.realtime import get_realtime_hub
from sentinelx_controller.infrastructure.realtime.hub import RealtimeHub
from sentinelx_controller.infrastructure.realtime.publisher import CommittedPublisher
from sentinelx_controller.modules.detection.router import get_detection_service
from sentinelx_controller.modules.detection.service import DetectionService
from sentinelx_controller.modules.incidents.repository import IncidentRepository
from sentinelx_controller.modules.incidents.service import IncidentService


def get_incident_service(
    background_tasks: BackgroundTasks,
    session: Annotated[AsyncSession, Depends(get_db_session, scope="function")],
    realtime_hub: Annotated[RealtimeHub, Depends(get_realtime_hub)],
    detection_service: Annotated[DetectionService, Depends(get_detection_service)],
) -> IncidentService:
    """Dependency injection for IncidentService."""
    repo = IncidentRepository(session)
    publisher = CommittedPublisher(background_tasks, realtime_hub, session)
    return IncidentService(
        repository=repo,
        detection_service=detection_service,
        realtime_hub=realtime_hub,
        publisher=publisher,
    )
