import asyncio
import time
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest

from lab.backend.app import StressJobs
from sentinelx_common.contracts.command_parameters import WORKLOAD_UNIT, normalize_command
from tests.core_helpers import core_harness


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "cpu,enabled,matched,automatic",
    [
        (True, True, True, False),
        (False, True, True, False),
        (True, True, True, True),
        (False, True, True, True),
        (True, False, True, True),
        (False, False, True, True),
        (True, True, False, True),
        (False, True, False, True),
    ],
)
async def test_service_recovery(cpu: bool, enabled: bool, matched: bool, automatic: bool) -> None:
    action = "RESTART_WORKLOAD" if cpu else "CLEAR_APP_CACHE"
    detector = "cpu_threshold_detector" if cpu else "memory_exhaustion_detector"
    async with core_harness() as h:
        url = f"/projects/{h.project}/defense-policies"
        policy = dict(
            name="Demo service",
            event_type=detector,
            action_type=action,
            block_duration_seconds=0,
            cooldown_seconds=30,
        )
        for invalid in (
            {"cooldown_seconds": 0},
            {"event_type": "disk_saturation_detector"},
            {"target_params": {"target": "sshd"}},
        ):
            r = await h.client.post("/api/v1" + url, json={**policy, **invalid})
            assert r.status_code == 422, r.text
        saved = await h.post(url, policy)
        path = f"/api/v1/defense-policies/{saved['id']}"
        disabled = await h.client.patch(path, json={"enabled": False})
        assert disabled.json()["enabled"] is False
        assert disabled.json()["action_type"] == action
        if automatic:
            active = await h.client.patch(path, json={"enabled": True, "is_auto_execute": True})
            assert active.json()["enabled"] is True
            assert active.json()["action_type"] == action
        caps = ["ALERT_ONLY", action] if enabled else ["ALERT_ONLY"]
        await h.heartbeat(supported_actions=caps)
        now = datetime.now(UTC) + timedelta(seconds=4 if not cpu else 0)
        unit = WORKLOAD_UNIT if matched else "other.service"
        await h.post(
            "/telemetry/metrics",
            {
                "node_id": h.node,
                "agent_id": h.agent,
                "sequence": 1,
                "sent_at": now.isoformat(),
                "samples": [
                    {
                        "observed_at": (now - timedelta(seconds=i)).isoformat(),
                        "cpu_percent": 98 if cpu else 12,
                        "memory_percent": 35,
                        "top_process_name": unit.removesuffix(".service"),
                        "top_process_cgroup": unit,
                        "top_process_cpu_percent": 94 if cpu else 1,
                        "service_memory": {
                            "unit": unit,
                            "current_bytes": (22 if cpu else 96) * 1024**2,
                            "high_bytes": 100 * 1024**2,
                        },
                    }
                    for i in (10, 5, 0)
                ],
            },
        )
        commands = await h.heartbeat(supported_actions=caps)
        if not automatic:
            assert commands == []
            assert (await h.client.get("/api/v1/defense/actions")).json()["items"] == []
            incident = (await h.client.get("/api/v1/incidents")).json()["items"][0]
            assert incident["status"] == "DETECTED"
            assert incident["latest_decision"]["status"] == "DENIED_DISABLED"
            return
        assert len(commands) == 1
        command = commands[0]
        assert command["action_type"] == (action if enabled and matched else "ALERT_ONLY")
        assert not command.get("target_ip")
        if enabled and matched:
            payload = command["command_payload"]
            assert payload["target"] == WORKLOAD_UNIT
            metadata = {
                "action": action,
                "target": WORKLOAD_UNIT,
                "executor": "service_recovery",
                "verified": True,
                "previous_pid": 100,
                "pid": 101 if cpu else 100,
                **({} if cpu else {"before_bytes": 150, "after_bytes": 40, "released_pages": 10}),
            }
            for wrong in ({"verified": False}, {"target": "sshd"}, {"pid": 100 if cpu else 101}):
                assert (
                    await h.ack(command, execution_metadata={**metadata, **wrong})
                ).status_code == 422
            receipt = await h.ack(command, execution_metadata=metadata)
            assert receipt.status_code == 200, receipt.text
            assert (await h.ack(command, execution_metadata=metadata)).status_code == 200
            assert (await h.client.get("/api/v1/incidents")).json()["items"][0][
                "status"
            ] == "MITIGATING"
            assert datetime.fromisoformat(payload["observed_at"]) == now
            for bad in ({"target": "sshd"}, {"extra": True}, {"observed_at": "2026-01-01"}):
                with pytest.raises(ValueError):
                    normalize_command(action, None, {**payload, **bad})


@pytest.mark.asyncio
async def test_cache_recovery_targets_only_current_catalog() -> None:
    jobs = StressJobs()
    try:
        jobs.business_started["memory"] = time.time()
        jobs.warmup = asyncio.create_task(jobs.warm_catalog(1024**2, 10))
        async with asyncio.timeout(4):
            while not jobs.pages:
                await asyncio.sleep(0.01)
        assert (await jobs.recover("CLEAR_APP_CACHE", time.time() - 21))["skipped"]
        assert (await jobs.recover("CLEAR_APP_CACHE", jobs.business_started["memory"] - 1))[
            "skipped"
        ]
        assert (await jobs.recover("RESTART_WORKLOAD", time.time()))["skipped"]
        assert jobs.pages
        assert (await jobs.recover("CLEAR_APP_CACHE", time.time()))["released_pages"]
        assert not jobs.pages and not jobs.active("memory")
        assert (await jobs.recover("CLEAR_APP_CACHE", time.time()))["skipped"]
    finally:
        await jobs.stop()
        jobs.exports.cleanup()


@pytest.mark.asyncio
async def test_restart_only_once_during_export() -> None:
    jobs = StressJobs()
    try:
        with (
            patch.object(jobs, "active", side_effect=lambda kind: kind == "cpu"),
            patch.object(asyncio.get_running_loop(), "call_later") as later,
        ):
            assert (await jobs.recover("RESTART_WORKLOAD", time.time()))["skipped"]
            jobs.business_started["cpu"] = time.time()
            assert (await jobs.recover("RESTART_WORKLOAD", time.time()))["accepted"]
            assert (await jobs.recover("RESTART_WORKLOAD", time.time()))["skipped"]
            later.assert_called_once()
    finally:
        jobs.exports.cleanup()
