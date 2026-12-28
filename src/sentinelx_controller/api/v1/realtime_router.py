"""WebSocket realtime endpoint and connection handling."""

import asyncio
import json
import logging
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import AwareDatetime, BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from sentinelx_common.contracts.realtime import RealtimeEventType, RealtimeMessage
from sentinelx_controller.infrastructure.database.session import get_db_session
from sentinelx_controller.infrastructure.realtime import get_realtime_hub
from sentinelx_controller.infrastructure.realtime.activity import recent_activity
from sentinelx_controller.infrastructure.realtime.hub import RealtimeHub
from sentinelx_controller.modules.detection.router import get_detection_service
from sentinelx_controller.modules.detection.service import DetectionService
from sentinelx_controller.modules.nodes.dependencies import get_node_service
from sentinelx_controller.modules.nodes.service import NodeService

logger = logging.getLogger("sentinelx_controller.api.v1.realtime")

router = APIRouter(tags=["realtime"])


@router.get("/projects/{project_id}/activity")
async def get_project_activity(
    project_id: UUID,
    session: Annotated[AsyncSession, Depends(get_db_session, scope="function")],
    nodes: Annotated[NodeService, Depends(get_node_service)],
    limit: int = Query(default=5, ge=1, le=50),
) -> list[RealtimeMessage]:
    members = await nodes.list_nodes(project_id_str=str(project_id))
    return await recent_activity(session, project_id, [UUID(n.node_id) for n in members], limit)


class JournalCursor(BaseModel):
    at: AwareDatetime
    key: UUID


class JournalPage(BaseModel):
    items: list[RealtimeMessage]
    next_cursor: JournalCursor | None


@router.get("/projects/{project_id}/journal")
async def project_journal(
    project_id: UUID,
    session: Annotated[AsyncSession, Depends(get_db_session, scope="function")],
    nodes: Annotated[NodeService, Depends(get_node_service)],
    detections: Annotated[DetectionService, Depends(get_detection_service)],
    node_id: UUID | None = None,
    since: AwareDatetime | None = None,
    before: AwareDatetime | None = None,
    before_id: UUID | None = None,
    limit: int = Query(default=50, ge=1, le=100),
) -> JournalPage:
    """Merge two indexed histories using a stable time/UUID boundary across page loads."""
    if (before is None) != (before_id is None):
        raise HTTPException(422, "Provide both before and before_id")
    if since:
        since = since.astimezone(UTC)
    cursor = (before.astimezone(UTC), before_id) if before and before_id else None
    members = await nodes.list_nodes(project_id_str=str(project_id))
    ids = [UUID(n.node_id) for n in members]
    if node_id:
        if node_id not in ids:
            raise HTTPException(404, "Node not in project")
        ids = [node_id]
    rows = await recent_activity(
        session,
        project_id,
        ids,
        limit + 1,
        since=since,
        before=cursor,
        node_id=node_id,
        journal=True,
    )
    rows.extend(await detections.journal_page(ids, limit + 1, since, cursor))
    rows.sort(key=lambda row: (row.timestamp, row.data["record_id"]), reverse=True)
    next_cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        next_cursor = JournalCursor(at=last.timestamp, key=UUID(last.data["record_id"]))
    return JournalPage(items=rows[:limit], next_cursor=next_cursor)


@router.websocket("/ws")
async def websocket_realtime_endpoint(
    websocket: WebSocket,
    hub: Annotated[RealtimeHub, Depends(get_realtime_hub)],
) -> None:
    """Bi-directional WebSocket connection for realtime telemetry & heartbeats."""
    await hub.connect(websocket)
    try:
        while True:
            raw_text = await websocket.receive_text()
            try:
                msg_dict = json.loads(raw_text)
                event_name = msg_dict.get("event") if isinstance(msg_dict, dict) else None
            except Exception:
                event_name = raw_text.strip().lower()

            if event_name == RealtimeEventType.PING.value or event_name == "ping":
                pong = RealtimeMessage(
                    event=RealtimeEventType.PONG.value,
                    data={},
                    timestamp=datetime.now(UTC),
                )
                await asyncio.wait_for(websocket.send_text(pong.model_dump_json()), timeout=2.0)
    except WebSocketDisconnect:
        pass
    except Exception as err:
        logger.warning("WebSocket client encountered exception: %s", err)
    finally:
        await hub.disconnect(websocket)


@router.get("/ws/status", summary="Get realtime hub connection metrics")
async def get_realtime_status(
    hub: Annotated[RealtimeHub, Depends(get_realtime_hub)],
) -> dict[str, Any]:
    """Return current connection count from RealtimeHub."""
    return {
        "status": "online",
        "active_connections": hub.connection_count,
        "timestamp": datetime.now(UTC).isoformat(),
    }
