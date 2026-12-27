"""Regression coverage for retried telemetry and truthful Agent runtime reporting."""

from datetime import UTC, datetime, timedelta

import pytest

from tests.core_helpers import core_harness


@pytest.mark.asyncio
async def test_metric_retries_are_idempotent_and_process_details_survive_rest() -> None:
    async with core_harness() as h:
        now = datetime.now(UTC)
        sample = {
            "observed_at": now.isoformat(),
            "cpu_percent": 96,
            "memory_percent": 40,
            "top_process_name": "demo-worker",
            "top_process_pid": 123,
            "top_process_cpu_percent": 150,
            "top_process_memory_percent": 15,
            "top_process_count": 2,
            "top_process_cgroup": "demo-webapp.service",
        }
        batch = {
            "node_id": h.node,
            "agent_id": h.agent,
            "sequence": 1,
            "sent_at": now.isoformat(),
            "samples": [sample],
        }
        assert (await h.post("/telemetry/metrics", batch))["processed_count"] == 1
        for _ in range(3):
            assert (await h.post("/telemetry/metrics", batch))["processed_count"] == 0
        second = {**sample, "observed_at": (now + timedelta(seconds=5)).isoformat()}
        batch["samples"] = [sample, second]
        batch["sequence"] = 2
        assert (await h.post("/telemetry/metrics", batch))["processed_count"] == 1
        history = await h.client.get(f"/api/v1/telemetry/nodes/{h.node}/metrics")
        assert history.status_code == 200, history.text
        rows = history.json()["samples"]
        assert len(rows) == 2
        for field in (
            "top_process_name",
            "top_process_pid",
            "top_process_cpu_percent",
            "top_process_memory_percent",
            "top_process_count",
            "top_process_cgroup",
        ):
            assert rows[0][field] == sample[field]
        # Replaying a high sample must not fabricate three consecutive observations.
        assert (await h.client.get("/api/v1/detection-events")).json()["items"] == []


@pytest.mark.asyncio
async def test_online_agent_can_report_degraded_capture_and_disabled_executor() -> None:
    async with core_harness() as h:
        heartbeat = await h.client.post(
            "/api/v1/nodes/heartbeat",
            json={
                "node_id": h.node,
                "agent_id": h.agent,
                "sequence": 1,
                "sent_at": datetime.now(UTC).isoformat(),
                "executor_mode": "simulated",
                "runtime_status": {
                    "resource": "ready",
                    "network": "degraded",
                    "executor": "disabled",
                    "network_error": "PermissionError",
                },
            },
        )
        assert heartbeat.status_code == 200, heartbeat.text
        node = (await h.client.get(f"/api/v1/nodes/{h.node}")).json()
        assert node["status"] == "online"
        runtime = node["agent_capabilities"]["runtime_status"]
        assert runtime["network"] == "degraded"
        assert runtime["executor"] == "disabled"
