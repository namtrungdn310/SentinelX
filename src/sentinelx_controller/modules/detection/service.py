"""Application service layer for Detection module."""

import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, Request, status

from sentinelx_common.contracts.detection import (
    DetectionEventContract,
    DetectionEventListResponse,
    DetectionEventResponse,
    DetectionSeverity,
)
from sentinelx_common.contracts.network import NetworkWindow
from sentinelx_common.contracts.realtime import RealtimeEventType, RealtimeMessage
from sentinelx_common.contracts.telemetry import MetricSample
from sentinelx_common.utils.time import ensure_utc
from sentinelx_controller.infrastructure.realtime.hub import RealtimeHub
from sentinelx_controller.infrastructure.realtime.publisher import CommittedPublisher
from sentinelx_controller.modules.detection.engine import DetectionEngine
from sentinelx_controller.modules.detection.repository import DetectionRepository

logger = logging.getLogger(__name__)


def get_detection_engine(request: Request) -> DetectionEngine:
    """App-local immutable evaluator; per-node cursors/cooldown live in PostgreSQL."""
    if not hasattr(request.app.state, "detection_engine"):
        request.app.state.detection_engine = DetectionEngine(
            **request.app.state.settings.detection.model_dump(),
        )
    engine: DetectionEngine = request.app.state.detection_engine
    return engine


class DetectionService:
    """Public application service orchestrating Detection evaluation and queries."""

    def __init__(
        self,
        repository: DetectionRepository,
        engine: DetectionEngine,
        realtime_hub: RealtimeHub | None = None,
        publisher: CommittedPublisher | None = None,
    ) -> None:
        self._repo = repository
        self._engine = engine
        self._realtime_hub = realtime_hub
        self._publisher = publisher

    async def link_to_incident(self, event_ids: list[uuid.UUID], incident_id: uuid.UUID) -> None:
        await self._repo.link_events_to_incident(event_ids, incident_id)

    async def incident_counts(self, ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
        return await self._repo.incident_counts(ids)

    async def reset_attacker_cooldown(self, node_id: uuid.UUID, attacker_ip: str) -> None:
        """Clear per-attacker detection cooldown when an operator manually unblocks an IP."""
        cleaned = attacker_ip.strip()
        if not cleaned:
            return
        record = await self._repo.lock_state(node_id)
        raw_alerts = record.state.get("network_alerts")
        if not isinstance(raw_alerts, dict) or not raw_alerts:
            return
        suffix = f":{cleaned}"
        filtered = {k: v for k, v in raw_alerts.items() if not str(k).endswith(suffix)}
        if len(filtered) != len(raw_alerts):
            updated = dict(record.state)
            updated["network_alerts"] = filtered
            record.state = updated

    async def observed_quiet(
        self,
        incident_id: uuid.UUID,
        quiet_after: datetime,
        *,
        network: bool,
    ) -> bool:
        now = datetime.now(UTC)
        states = await self._repo.incident_states(incident_id)
        if not states:
            return False
        max_stale = timedelta(seconds=max(90, self._engine._future_skew))
        max_future = timedelta(seconds=max(60, self._engine._future_skew))
        specific_key = "last_network_anomaly_at" if network else "last_resource_anomaly_at"
        for state in states:
            observed = state.get("network_observed_at" if network else "resource_observed_at")
            anomaly = state.get(specific_key) or state.get("last_anomaly_at")
            if not isinstance(observed, str) or not isinstance(anomaly, str):
                return False
            timestamp = datetime.fromisoformat(observed)
            if timestamp < now - max_stale or timestamp > now + max_future:
                return False
            if timestamp <= quiet_after or datetime.fromisoformat(anomaly) > quiet_after:
                return False
            if network and not state.get("network_observation_complete", False):
                return False
            if not network:
                samples = state.get("samples", [])
                if not isinstance(samples, list) or len(samples) < 3:
                    return False
                for sample in samples[-3:]:
                    value = MetricSample.model_validate(sample)
                    if value.cpu_percent >= 80 or value.memory_percent >= 85:
                        return False
                    if value.service_memory and value.service_memory.percent >= 85:
                        return False
                    if value.disk_percent is not None and value.disk_percent >= 85:
                        return False
        return True

    async def evaluate_metrics(
        self,
        node_id: uuid.UUID,
        samples: list[MetricSample],
    ) -> list[DetectionEventContract]:
        """Evaluate incoming metric samples and emit events if anomalies detected."""
        record = await self._repo.lock_state(node_id)
        events, updated = self._engine.evaluate_state(node_id, samples, record.state)
        if events:
            await self._repo.save_events(events)
        record.state = updated

        # HTTP dependencies queue delivery until the shared DB transaction commits.
        if self._realtime_hub is not None or self._publisher is not None:
            now = datetime.now(UTC)
            for ev in events:
                msg = RealtimeMessage(
                    event=RealtimeEventType.DETECTION_ALERT.value,
                    data=ev.model_dump(mode="json"),
                    timestamp=now,
                )
                if self._publisher is not None:
                    self._publisher.enqueue(msg)
                elif self._realtime_hub is not None:
                    await self._realtime_hub.broadcast(msg)
                logger.warning(
                    "Detection candidate evaluated: node=%s detector=%s severity=%s",
                    node_id,
                    ev.detector_name,
                    ev.severity,
                )

        return events

    async def evaluate_network_windows(
        self,
        node_id: uuid.UUID,
        windows: list[NetworkWindow],
        *,
        profile: str | None = None,
    ) -> list[DetectionEventContract]:
        """Evaluate incoming network windows and emit events if attacks/anomalies detected."""
        if not windows:
            return []

        record = await self._repo.lock_state(node_id)
        events, updated = self._engine.evaluate_network_state(
            node_id,
            windows,
            record.state,
            profile=profile,
        )
        if events:
            await self._repo.save_events(events)
        record.state = updated

        if self._realtime_hub is not None or self._publisher is not None:
            now = datetime.now(UTC)
            for ev in events:
                msg = RealtimeMessage(
                    event=RealtimeEventType.DETECTION_ALERT.value,
                    data=ev.model_dump(mode="json"),
                    timestamp=now,
                )
                if self._publisher is not None:
                    self._publisher.enqueue(msg)
                elif self._realtime_hub is not None:
                    await self._realtime_hub.broadcast(msg)
                logger.warning(
                    "Network attack evaluated: node=%s detector=%s attacker=%s severity=%s",
                    node_id,
                    ev.detector_name,
                    ev.attacker_ip,
                    ev.severity,
                )

        return events

    async def journal_page(
        self,
        node_ids: list[uuid.UUID],
        limit: int,
        since: datetime | None,
        before: tuple[datetime, uuid.UUID] | None,
    ) -> list[RealtimeMessage]:
        records = await self._repo.journal_page(node_ids, limit, since, before)
        return [
            RealtimeMessage(
                event=RealtimeEventType.DETECTION_ALERT.value,
                timestamp=ensure_utc(row.detected_at),
                data={
                    "id": str(row.id),
                    "record_id": str(row.id),
                    "node_id": str(row.node_id),
                    "severity": row.severity,
                    "incident_id": str(row.incident_id) if row.incident_id else None,
                    "attacker_ip": row.attacker_ip,
                    "detector_name": row.detector_name,
                    "details": row.details,
                },
            )
            for row in records
        ]

    async def list_events(
        self,
        node_id_str: str | None = None,
        incident_id_str: str | None = None,
        severity: str | None = None,
        start_time: datetime | None = None,
        end_time: datetime | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> DetectionEventListResponse:
        """Query list of detection events with pagination and filters."""
        if start_time is not None:
            start_time = ensure_utc(start_time)
        if end_time is not None:
            end_time = ensure_utc(end_time)
        if start_time is not None and end_time is not None and start_time > end_time:
            raise HTTPException(422, "start_time must not be after end_time")
        node_uuid: uuid.UUID | None = None
        if node_id_str is not None:
            try:
                node_uuid = uuid.UUID(node_id_str)
            except ValueError as err:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Invalid node UUID format",
                ) from err

        incident_uuid: uuid.UUID | None = None
        if incident_id_str is not None:
            try:
                incident_uuid = uuid.UUID(incident_id_str)
            except ValueError as err:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail="Invalid incident UUID format",
                ) from err

        models = await self._repo.query_events(
            node_id=node_uuid,
            incident_id=incident_uuid,
            severity=severity,
            start_time=start_time,
            end_time=end_time,
            limit=limit,
            offset=offset,
        )

        items = [
            DetectionEventResponse(
                id=str(m.id),
                incident_id=str(m.incident_id) if m.incident_id else None,
                node_id=str(m.node_id),
                detector_name=m.detector_name,
                severity=DetectionSeverity(m.severity),
                attacker_ip=m.attacker_ip,
                confidence_score=m.confidence_score,
                details=m.details,
                detected_at=ensure_utc(m.detected_at),
            )
            for m in models
        ]

        total = await self._repo.count_events(
            node_uuid, severity, start_time, end_time, incident_id=incident_uuid
        )
        return DetectionEventListResponse(total=total, items=items)

    async def get_event(self, event_id_str: str) -> DetectionEventResponse:
        """Get single event details by UUID string."""
        try:
            event_uuid = uuid.UUID(event_id_str)
        except ValueError as err:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid event UUID format",
            ) from err

        model = await self._repo.get_by_id(event_uuid)
        if model is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Detection event not found",
            )

        return DetectionEventResponse(
            id=str(model.id),
            incident_id=str(model.incident_id) if model.incident_id else None,
            node_id=str(model.node_id),
            detector_name=model.detector_name,
            severity=DetectionSeverity(model.severity),
            attacker_ip=model.attacker_ip,
            confidence_score=model.confidence_score,
            details=model.details,
            detected_at=ensure_utc(model.detected_at),
        )
