"""Ordered resource evaluation, replay cursors and serializable detection state."""

import logging
import uuid
from collections import deque
from datetime import UTC, datetime
from typing import Any

from sentinelx_common.contracts.detection import DetectionEventContract, DetectionSeverity
from sentinelx_common.contracts.network import NetworkWindow
from sentinelx_common.contracts.telemetry import MetricSample
from sentinelx_controller.modules.detection.detectors.base import BaseDetector
from sentinelx_controller.modules.detection.detectors.cpu import CpuThresholdDetector
from sentinelx_controller.modules.detection.detectors.disk import DiskSaturationDetector
from sentinelx_controller.modules.detection.detectors.memory import MemoryExhaustionDetector
from sentinelx_controller.modules.detection.detectors.network_base import BaseNetworkDetector
from sentinelx_controller.modules.detection.detectors.port_scan import PortScanDetector
from sentinelx_controller.modules.detection.detectors.syn_flood import SynFloodDetector
from sentinelx_controller.modules.detection.detectors.traffic_spike import TrafficSpikeDetector

logger = logging.getLogger(__name__)


class DetectionEngine:
    """Production evaluates transaction-owned state, without a shared node cache.

    process_samples remains useful for isolated tests/tools; its cache is bounded.
    """

    def __init__(
        self,
        window_size: int = 10,
        cooldown_seconds: int = 60,
        detectors: list[BaseDetector] | None = None,
        network_detectors: list[BaseNetworkDetector] | None = None,
        *,
        max_gap_seconds: int = 60,
        max_sample_age_seconds: int = 86400,
        future_skew_seconds: int = 30,
        network_state_max_entries: int = 2048,
        network_state_ttl_seconds: int = 3600,
    ) -> None:
        if not 3 <= window_size <= 100 or min(cooldown_seconds, future_skew_seconds) < 0:
            raise ValueError("Invalid detection window/cooldown")
        if min(max_gap_seconds, max_sample_age_seconds) <= 0:
            raise ValueError("Detection age/gap limits must be positive")
        self._window_size, self._cooldown_seconds = window_size, cooldown_seconds
        self._network_state_max = network_state_max_entries
        self._network_state_ttl = network_state_ttl_seconds
        self._last_anomaly_at: datetime | None = None
        self._max_gap, self._max_age, self._future_skew = (
            max_gap_seconds,
            max_sample_age_seconds,
            future_skew_seconds,
        )
        self._detectors_custom = detectors is not None
        self._network_detectors_custom = network_detectors is not None
        self._detectors = (
            detectors
            if detectors is not None
            else [
                CpuThresholdDetector(),
                MemoryExhaustionDetector(),
                DiskSaturationDetector(),
            ]
        )
        self._network_detectors = (
            network_detectors
            if network_detectors is not None
            else [
                SynFloodDetector(),
                PortScanDetector(),
                TrafficSpikeDetector(),
            ]
        )
        self._windows: dict[uuid.UUID, deque[MetricSample]] = {}
        self._last_alerts: dict[tuple[uuid.UUID, str], tuple[datetime, DetectionSeverity]] = {}

    def _network_detectors_for_profile(self, profile: str | None) -> list[BaseNetworkDetector]:
        if self._network_detectors_custom or not profile or profile == "balanced":
            return self._network_detectors
        if profile == "high_sensitivity":
            return [
                SynFloodDetector(min_syn=30, syn_ack_ratio=2.5),
                PortScanDetector(port_threshold=10),
                TrafficSpikeDetector(),
            ]
        if profile == "resource_saving":
            return [
                SynFloodDetector(min_syn=80, syn_ack_ratio=4.0),
                PortScanDetector(port_threshold=25),
                TrafficSpikeDetector(),
            ]
        return self._network_detectors

    def process_samples(
        self, node_id: uuid.UUID, new_samples: list[MetricSample], *, now: datetime | None = None
    ) -> list[DetectionEventContract]:
        if not new_samples:
            return []
        if node_id not in self._windows:
            if len(self._windows) >= 2048:
                self.clear_node_state(next(iter(self._windows)))
            self._windows[node_id] = deque(maxlen=self._window_size)
        window = self._windows[node_id]
        received = now or datetime.now(UTC)
        events: list[DetectionEventContract] = []
        for sample in sorted(new_samples, key=lambda item: item.observed_at):
            age = (received - sample.observed_at).total_seconds()
            if age > self._max_age or age < -self._future_skew:
                logger.warning(
                    "Dropping metric sample for node %s outside valid clock window (age=%.1fs)",
                    node_id,
                    age,
                )
                continue
            if window:
                gap = (sample.observed_at - window[-1].observed_at).total_seconds()
                if gap <= 0:
                    continue
                if gap > self._max_gap:
                    window.clear()
            window.append(sample)
            for detector in self._detectors:
                event = detector.evaluate(node_id, list(window))
                if event is not None:
                    self._last_anomaly_at = sample.observed_at
                if event is not None and self._should_emit_alert(node_id, event):
                    self._last_alerts[(node_id, event.detector_name)] = (
                        event.detected_at,
                        event.severity,
                    )
                    events.append(event)
        return events

    def evaluate_state(
        self,
        node_id: uuid.UUID,
        samples: list[MetricSample],
        state: dict[str, Any],
        *,
        now: datetime | None = None,
    ) -> tuple[list[DetectionEventContract], dict[str, Any]]:
        """Return candidates/new state without mutating the shared engine or input state."""
        local = DetectionEngine(
            self._window_size,
            self._cooldown_seconds,
            self._detectors,
            network_detectors=self._network_detectors,
            max_gap_seconds=self._max_gap,
            max_sample_age_seconds=self._max_age,
            future_skew_seconds=self._future_skew,
        )
        local._windows[node_id] = deque(
            (MetricSample.model_validate(item) for item in state.get("samples", [])),
            maxlen=self._window_size,
        )
        for name, alert in state.get("alerts", {}).items():
            local._last_alerts[(node_id, name)] = (
                datetime.fromisoformat(alert["time"]),
                DetectionSeverity(alert["severity"]),
            )
        events = local.process_samples(node_id, samples, now=now)
        updated: dict[str, Any] = dict(state)
        updated["samples"] = [sample.model_dump(mode="json") for sample in local._windows[node_id]]
        updated["alerts"] = {
            name: {"time": stamp.isoformat(), "severity": severity.value}
            for (node, name), (stamp, severity) in local._last_alerts.items()
            if node == node_id
        }
        if local._last_anomaly_at is not None:
            updated["last_anomaly_at"] = max(
                local._last_anomaly_at,
                datetime.fromisoformat(
                    state.get("last_anomaly_at", local._last_anomaly_at.isoformat())
                ),
            ).isoformat()
            updated["last_resource_anomaly_at"] = max(
                local._last_anomaly_at,
                datetime.fromisoformat(
                    state.get("last_resource_anomaly_at", local._last_anomaly_at.isoformat())
                ),
            ).isoformat()
        if local._windows[node_id]:
            updated["resource_observed_at"] = local._windows[node_id][-1].observed_at.isoformat()
        return events, updated

    def evaluate_network_state(
        self,
        node_id: uuid.UUID,
        windows: list[NetworkWindow],
        state: dict[str, Any],
        *,
        now: datetime | None = None,
        profile: str | None = None,
    ) -> tuple[list[DetectionEventContract], dict[str, Any]]:
        """Evaluate network windows and track cooldown scoped per attacker IP."""
        if not windows:
            return [], dict(state)

        updated: dict[str, Any] = dict(state)
        received = now or datetime.now(UTC)
        active_network_detectors = self._network_detectors_for_profile(profile)
        network_alerts: dict[str, dict[str, str]] = {
            key: alert
            for key, alert in state.get("network_alerts", {}).items()
            if -self._future_skew
            <= (received - datetime.fromisoformat(alert["time"])).total_seconds()
            <= self._network_state_ttl
        }
        cursors: dict[str, str] = dict(state.get("network_cursors", {}))
        events: list[DetectionEventContract] = []

        for window in sorted(windows, key=lambda w: (w.window_end, str(w.window_id))):
            age = (received - window.window_end).total_seconds()
            if age > self._max_age or age < -self._future_skew:
                logger.warning(
                    "Dropping network window %s for node %s outside valid clock window (age=%.1fs)",
                    window.window_id,
                    node_id,
                    age,
                )
                continue
            previous_end = cursors.get(window.interface)
            if previous_end and window.window_end <= datetime.fromisoformat(previous_end):
                continue
            cursors[window.interface] = window.window_end.isoformat()
            updated["network_observed_at"] = window.window_end.isoformat()
            updated["network_observation_complete"] = not (
                window.omitted_packets or window.skipped_windows
            )
            for detector in active_network_detectors:
                candidates = detector.evaluate(node_id, window)
                for candidate in candidates:
                    updated["last_anomaly_at"] = max(
                        candidate.detected_at,
                        datetime.fromisoformat(
                            updated.get("last_anomaly_at", candidate.detected_at.isoformat())
                        ),
                    ).isoformat()
                    updated["last_network_anomaly_at"] = max(
                        candidate.detected_at,
                        datetime.fromisoformat(
                            updated.get(
                                "last_network_anomaly_at", candidate.detected_at.isoformat()
                            )
                        ),
                    ).isoformat()
                    alert_key = f"{candidate.detector_name}:{candidate.attacker_ip}"
                    previous = network_alerts.get(alert_key)
                    should_emit = True

                    if previous is not None:
                        last_time = datetime.fromisoformat(previous["time"])
                        prev_severity = DetectionSeverity(previous["severity"])
                        escalated = (
                            prev_severity != DetectionSeverity.CRITICAL
                            and candidate.severity == DetectionSeverity.CRITICAL
                        )
                        cooldown_elapsed = (
                            candidate.detected_at - last_time
                        ).total_seconds() >= self._cooldown_seconds
                        should_emit = escalated or cooldown_elapsed

                    if should_emit:
                        network_alerts[alert_key] = {
                            "time": candidate.detected_at.isoformat(),
                            "severity": candidate.severity.value,
                        }
                        events.append(candidate)

        updated["network_alerts"] = dict(
            sorted(
                network_alerts.items(),
                key=lambda pair: pair[1]["time"],
            )[-self._network_state_max :]
        )
        updated["network_cursors"] = dict(sorted(cursors.items(), key=lambda pair: pair[1])[-16:])
        return events, updated

    def _should_emit_alert(self, node_id: uuid.UUID, event: DetectionEventContract) -> bool:
        previous = self._last_alerts.get((node_id, event.detector_name))
        if previous is None:
            return True
        last_time, severity = previous
        return (
            severity != DetectionSeverity.CRITICAL and event.severity == DetectionSeverity.CRITICAL
        ) or (event.detected_at - last_time).total_seconds() >= self._cooldown_seconds

    def clear_node_state(self, node_id: uuid.UUID) -> None:
        self._windows.pop(node_id, None)
        for key in [key for key in self._last_alerts if key[0] == node_id]:
            self._last_alerts.pop(key, None)
