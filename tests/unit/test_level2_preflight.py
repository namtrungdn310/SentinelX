"""A healthy heartbeat alone cannot pass capture/defense readiness."""

import argparse
from datetime import UTC, datetime
from typing import Any

import pytest

from scripts import level2_preflight


def test_online_with_failed_capture_is_reported_as_failed_preflight(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def probe(base: str, path: str) -> dict[str, Any] | list[Any]:
        if path.endswith("/health"):
            return {"status": "ok"}
        if path.endswith("/ready"):
            return {"database": "connected"}
        return [
            {
                "hostname": "vm",
                "status": "online",
                "last_seen": datetime.now(UTC).isoformat(),
                "agent_capabilities": {
                    "runtime_status": {"resource": "ready", "network": "degraded"}
                },
            }
        ]

    monkeypatch.setattr(level2_preflight, "probe", probe)
    report = level2_preflight.run(
        argparse.Namespace(
            controller="http://controller.test",
            project=None,
            expect_nodes=1,
            require_capture=True,
            require_firewall=False,
            lb=None,
            backend=[],
        )
    )
    assert not report["pass"]
    failed = [check["name"] for check in report["checks"] if not check["pass"]]
    assert failed == ["vm capture"]
