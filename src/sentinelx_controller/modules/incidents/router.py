"""REST API routes for Incidents module."""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from sentinelx_common.contracts.incidents import (
    IncidentDetailResponse,
    IncidentListResponse,
    IncidentResponse,
    IncidentStatus,
    IncidentUpdateRequest,
)
from sentinelx_controller.modules.incidents.dependencies import get_incident_service
from sentinelx_controller.modules.incidents.service import IncidentService
from sentinelx_controller.modules.recovery.router import get_recovery_service
from sentinelx_controller.modules.recovery.service import RecoveryService

__all__ = ["get_incident_service", "router"]

router = APIRouter(prefix="/incidents", tags=["incidents"])


@router.get(
    "",
    response_model=IncidentListResponse,
    status_code=status.HTTP_200_OK,
    summary="List incidents with pagination and filters",
)
async def list_incidents(
    service: Annotated[IncidentService, Depends(get_incident_service)],
    project_id: Annotated[str | None, Query(description="Filter by project UUID")] = None,
    node_id: Annotated[str | None, Query(description="Filter by node UUID")] = None,
    status: Annotated[
        str | None,
        Query(description="Filter by status (DETECTED, MITIGATING, RESOLVED)"),
    ] = None,
    severity: Annotated[str | None, Query(description="Filter by severity")] = None,
    start_time: Annotated[
        datetime | None,
        Query(description="Filter by started_at >= start_time"),
    ] = None,
    end_time: Annotated[
        datetime | None,
        Query(description="Filter by started_at <= end_time"),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=100, description="Items per page")] = 50,
    offset: Annotated[int, Query(ge=0, description="Page offset")] = 0,
) -> IncidentListResponse:
    """Retrieve list of incidents."""
    return await service.list_incidents(
        project_id_str=project_id,
        node_id_str=node_id,
        status=status,
        severity=severity,
        start_time=start_time,
        end_time=end_time,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/{incident_id}",
    response_model=IncidentDetailResponse,
    status_code=status.HTTP_200_OK,
    summary="Get incident details with associated detection events",
)
async def get_incident(
    incident_id: str,
    service: Annotated[IncidentService, Depends(get_incident_service)],
) -> IncidentDetailResponse:
    """Retrieve single incident details with events."""
    return await service.get_incident(incident_id)


@router.patch(
    "/{incident_id}",
    response_model=IncidentResponse,
    status_code=status.HTTP_200_OK,
    summary="Update incident status or summary",
)
async def update_incident(
    incident_id: str,
    request: IncidentUpdateRequest,
    service: Annotated[IncidentService, Depends(get_incident_service)],
    recovery_service: Annotated[RecoveryService, Depends(get_recovery_service)],
) -> IncidentResponse:
    """Update incident status (e.g. resolve or mark as false positive)."""
    updated = await service.update_incident(incident_id, request)
    if request.status in (IncidentStatus.RESOLVED, IncidentStatus.FALSE_POSITIVE):
        await recovery_service.revert_incident_actions(uuid.UUID(updated.id))
    return updated


@router.delete(
    "/{incident_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a resolved or closed incident",
)
async def delete_incident(
    incident_id: str,
    service: Annotated[IncidentService, Depends(get_incident_service)],
) -> None:
    """Delete an incident that has already been resolved or closed."""
    await service.delete_incident(incident_id)
