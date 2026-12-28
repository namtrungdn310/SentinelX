"""Memory exhaustion anomaly detector."""

import uuid
from datetime import UTC, datetime

from sentinelx_common.contracts.detection import (
    DetectionEventContract,
    DetectionSeverity,
    DetectorType,
    ResourceAnomalyDetail,
)
from sentinelx_common.contracts.telemetry import MetricSample
from sentinelx_controller.modules.detection.detectors.base import BaseDetector


class MemoryExhaustionDetector(BaseDetector):
    """Phát hiện cạn kiệt bộ nhớ RAM nghiêm trọng."""

    def __init__(
        self,
        warning_threshold: float = 85.0,
        critical_threshold: float = 95.0,
        consecutive_samples: int = 3,
    ) -> None:
        self._warning_threshold = warning_threshold
        self._critical_threshold = critical_threshold
        self._consecutive_samples = consecutive_samples

    @property
    def name(self) -> str:
        return DetectorType.MEMORY_EXHAUSTION.value

    def evaluate(
        self,
        node_id: uuid.UUID,
        window_samples: list[MetricSample],
    ) -> DetectionEventContract | None:
        """Đánh giá chuỗi mẫu metric RAM."""
        if len(window_samples) < self._consecutive_samples:
            return None

        recent_samples = window_samples[-self._consecutive_samples :]
        values = [s.memory_percent for s in recent_samples]
        metric = "memory_percent"
        context: dict[str, object] = {}

        if all(s.memory_percent >= self._critical_threshold for s in recent_samples):
            severity = DetectionSeverity.CRITICAL
            active_threshold = self._critical_threshold
        elif all(s.memory_percent >= self._warning_threshold for s in recent_samples):
            severity = DetectionSeverity.HIGH
            active_threshold = self._warning_threshold
        else:
            readings = [s.service_memory for s in recent_samples if s.service_memory is not None]
            if len(readings) != self._consecutive_samples or len(
                {(r.unit, r.high_bytes) for r in readings}
            ) != 1:
                return None
            values = [r.percent for r in readings]
            if min(values) < self._warning_threshold:
                return None
            metric = "service_memory_percent"
            severity = DetectionSeverity.HIGH
            active_threshold = self._warning_threshold
            if min(values) >= self._critical_threshold:
                severity = DetectionSeverity.CRITICAL
                active_threshold = self._critical_threshold
            context = {
                "service_unit": readings[-1].unit,
                "memory_current_bytes": readings[-1].current_bytes,
                "memory_high_bytes": readings[-1].high_bytes,
                "host_memory_percent": recent_samples[-1].memory_percent,
            }

        latest_sample = recent_samples[-1]
        earliest_sample = recent_samples[0]
        duration_seconds = max(
            0,
            int((latest_sample.observed_at - earliest_sample.observed_at).total_seconds()),
        )

        excess_ratio = (values[-1] - active_threshold) / max(
            1.0, (100.0 - active_threshold)
        )
        confidence = min(1.0, max(0.75, 0.75 + 0.25 * excess_ratio))

        return DetectionEventContract(
            node_id=str(node_id),
            detector_name=self.name,
            severity=severity,
            attacker_ip=None,
            confidence_score=round(confidence, 3),
            details=ResourceAnomalyDetail(
                metric_name=metric,
                current_value=round(values[-1], 2),
                threshold_value=active_threshold,
                window_duration_seconds=duration_seconds,
                consecutive_samples=self._consecutive_samples,
                extra_context={
                    **context,
                    "window_memory_values": [round(v, 2) for v in values],
                    "process_name": latest_sample.top_process_name,
                    "pid": latest_sample.top_process_pid,
                    "process_percent": latest_sample.top_process_memory_percent
                    if latest_sample.top_process_memory_percent is not None
                    else latest_sample.top_process_cpu_percent,
                    "process_memory_percent": latest_sample.top_process_memory_percent,
                    "process_cpu_percent": latest_sample.top_process_cpu_percent,
                    "process_count": latest_sample.top_process_count,
                    "cgroup": latest_sample.top_process_cgroup,
                },
            ),
            detected_at=latest_sample.observed_at or datetime.now(UTC),
        )
