"""Unit tests for MemoryExhaustionDetector."""

import uuid
from datetime import UTC, datetime, timedelta

from sentinelx_common.contracts.detection import DetectionSeverity, ResourceAnomalyDetail
from sentinelx_common.contracts.telemetry import MetricSample, ServiceMemory
from sentinelx_controller.modules.detection.detectors.memory import MemoryExhaustionDetector
from sentinelx_controller.modules.detection.engine import DetectionEngine
from sentinelx_controller.modules.incidents.service import _expected_title, _format_event_summary


def test_service_memory_needs_three_matching_samples_and_preserves_host_alerts() -> None:
    engine = DetectionEngine()
    node = uuid.uuid4()
    now = datetime.now(UTC)
    memory = ServiceMemory(unit="orders.service", current_bytes=220, high_bytes=240)
    samples = [
        MetricSample(
            observed_at=now - timedelta(seconds=5 * i),
            memory_percent=35 if i >= 3 else 90, cpu_percent=1,
            service_memory=memory,
        )
        for i in reversed(range(6))
    ]
    first, state = engine.evaluate_state(node, samples[:2], {})
    assert not first
    result, _ = engine.evaluate_state(node, samples[2:], state)
    assert len(result) == 2
    service, host = result
    assert service.resource_key != host.resource_key
    assert "dịch vụ" in _expected_title(service)
    assert "orders.service" in _format_event_summary(service)
    assert isinstance(service.details, ResourceAnomalyDetail)
    assert service.details.current_value == 91.67
    assert isinstance(host.details, ResourceAnomalyDetail)
    assert host.details.current_value == 90
    for other in (None, memory.model_copy(update={"unit": "new.service"})):
        samples[0].service_memory = other
        assert MemoryExhaustionDetector().evaluate(node, samples[:3]) is None


def test_memory_detector_normal_load_no_alert() -> None:
    """RAM bình thường (< 85%) không được sinh ra cảnh báo."""
    detector = MemoryExhaustionDetector(warning_threshold=85.0, consecutive_samples=3)
    node_id = uuid.uuid4()
    now = datetime.now(UTC)

    samples = [
        MetricSample(observed_at=now, cpu_percent=20.0, memory_percent=60.0),
        MetricSample(
            observed_at=now + timedelta(seconds=5), cpu_percent=20.0, memory_percent=65.0
        ),
        MetricSample(
            observed_at=now + timedelta(seconds=10), cpu_percent=20.0, memory_percent=70.0
        ),
    ]

    event = detector.evaluate(node_id, samples)
    assert event is None


def test_memory_detector_high_warning() -> None:
    """3 mẫu liên tiếp vượt ngưỡng 85% nhưng < 95% sinh ra HIGH."""
    detector = MemoryExhaustionDetector(
        warning_threshold=85.0,
        critical_threshold=95.0,
        consecutive_samples=3,
    )
    node_id = uuid.uuid4()
    now = datetime.now(UTC)

    samples = [
        MetricSample(observed_at=now, cpu_percent=20.0, memory_percent=87.0),
        MetricSample(
            observed_at=now + timedelta(seconds=5), cpu_percent=20.0, memory_percent=89.0
        ),
        MetricSample(
            observed_at=now + timedelta(seconds=10), cpu_percent=20.0, memory_percent=91.0
        ),
    ]

    event = detector.evaluate(node_id, samples)
    assert event is not None
    assert event.severity == DetectionSeverity.HIGH
    assert isinstance(event.details, ResourceAnomalyDetail)
    assert event.details.metric_name == "memory_percent"
    assert event.confidence_score >= 0.75


def test_memory_detector_critical_exhaustion() -> None:
    """3 mẫu liên tiếp vượt ngưỡng 95% sinh ra CRITICAL."""
    detector = MemoryExhaustionDetector(
        warning_threshold=85.0,
        critical_threshold=95.0,
        consecutive_samples=3,
    )
    node_id = uuid.uuid4()
    now = datetime.now(UTC)

    samples = [
        MetricSample(observed_at=now, cpu_percent=20.0, memory_percent=96.0),
        MetricSample(
            observed_at=now + timedelta(seconds=5), cpu_percent=20.0, memory_percent=97.0
        ),
        MetricSample(
            observed_at=now + timedelta(seconds=10), cpu_percent=20.0, memory_percent=98.0
        ),
    ]

    event = detector.evaluate(node_id, samples)
    assert event is not None
    assert event.severity == DetectionSeverity.CRITICAL
    assert event.confidence_score >= 0.85
