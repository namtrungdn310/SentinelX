"""Authenticated leases and state-machine regression tests."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from sentinelx_controller.modules.defense.models import DefenseActionModel
from tests.core_helpers import core_harness


@pytest.mark.asyncio
async def test_remove_firewall_history_keeps_commands_and_rejects_unsafe_batches() -> None:
    async with core_harness() as h:
        archive = "/api/v1/defense/history/delete"
        actions = "/api/v1/defense/actions"
        batch = {"project_id": h.project, "ids": []}
        safe = [
            ("BLOCK_IP_NFTABLES", "REVERTED"), ("BLOCK_IP_NFTABLES", "FAILED"),
            ("UNBLOCK_IP_NFTABLES", "APPLIED"), ("BLOCK_IP_NFTABLES", "CANCELLED"),
        ]
        protected = [
            ("BLOCK_IP_NFTABLES", "APPLIED"), ("UNBLOCK_IP_NFTABLES", "SENT"),
            ("BLOCK_IP_NFTABLES", "PENDING"), ("ALERT_ONLY", "SKIPPED"),
            ("RESTART_WORKLOAD", "FAILED"),
        ]
        ids = [uuid4() for _ in safe + protected]
        async with h.sessions.begin() as db:
            for key, (kind, state) in zip(ids, safe + protected, strict=True):
                db.add(DefenseActionModel(
                    id=key, node_id=UUID(h.node), action_type=kind, status=state,
                    created_at=datetime.now(UTC),
                    effective_until=datetime.now(UTC) - timedelta(days=1),
                ))
        batch["ids"] = [str(k) for k in ids[:len(safe)]]
        other = await h.post("/projects", {"name": "Other firewall"})
        wrong = {**batch, "project_id": other["project_id"]}
        assert (await h.client.post(archive, json=wrong)).status_code == 409
        for key in ids[len(safe):]:
            mixed = {**batch, "ids": [str(ids[0]), str(key)]}
            assert (await h.client.post(archive, json=mixed)).status_code == 409
        assert (await h.client.post(archive, json=batch)).status_code == 204
        history = (await h.client.get(actions, params={"firewall_history": True})).json()
        assert history["total"] == len(protected)
        assert {a["id"] for a in history["items"]} == {str(k) for k in ids[len(safe):]}
        assert (await h.client.get(actions)).json()["total"] == len(ids)
        assert (await h.client.get(f"{actions}/{ids[0]}")).json()["status"] == "REVERTED"


@pytest.mark.asyncio
async def test_defense_action_lifecycle_and_heartbeat_dispatch() -> None:
    async with core_harness() as h:
        action = await h.block()
        assert await h.heartbeat(version=1) == []
        command = (await h.heartbeat())[0]
        assert command["id"] == action["id"]
        assert await h.heartbeat() == []
        ack = await h.ack(command)
        assert ack.status_code == 200, ack.text
        saved = (await h.client.get(f"/api/v1/defense/actions/{action['id']}")).json()
        assert saved["status"] == "APPLIED"
        assert saved["execution_metadata"] == {"executor": "nftables"}
        assert saved["effective_until"] and saved["applied_at"]
        assert await h.heartbeat() == []
        path = f"/api/v1/projects/{h.project}/activity"
        result = await h.client.get(path, params={"limit": 2})
        assert result.status_code == 200
        activity = result.json()
        assert [row["event"] for row in activity] == [
            "defense_action_updated",
            "defense_action_created",
        ]
        assert activity[0]["data"]["status"] == "APPLIED"
        assert activity[0]["data"]["node_id"] == h.node
        assert all("command_payload" not in row["data"] for row in activity)
        assert "delivery_token" not in result.text
        other = await h.post("/projects", {"name": "other"})
        assert (await h.client.get(f"/api/v1/projects/{other['project_id']}/activity")).json() == []


@pytest.mark.asyncio
async def test_lost_response_is_redelivered_without_changing_identity() -> None:
    async with core_harness() as h:
        action = await h.block()
        first = (await h.heartbeat())[0]
        async with h.sessions() as db:
            row = await db.get(DefenseActionModel, UUID(action["id"]))
            assert row is not None
            row.leased_until = datetime.now(UTC) - timedelta(seconds=1)
            await db.commit()
        second = (await h.heartbeat())[0]
        assert first == second
        assert (await h.ack(second)).status_code == 200


@pytest.mark.asyncio
async def test_ack_requires_owner_delivery_token_and_terminal_result() -> None:
    async with core_harness() as h:
        action = await h.block()
        command = (await h.heartbeat())[0]
        assert (await h.ack(command, agent_id=str(uuid4()))).status_code == 403
        assert (await h.ack(command, node_id=str(uuid4()))).status_code == 403
        assert (await h.ack(command, delivery_token="wrong")).status_code == 409
        assert (await h.ack(command, action_id=str(uuid4()))).status_code == 422
        assert (await h.ack(command, state="PENDING")).status_code == 422
        assert (await h.ack(command, execution_metadata={"simulated": True})).status_code == 422
        result = await h.ack(command, state="SIMULATED", execution_metadata={"simulated": True})
        assert result.status_code == 200
        same = await h.ack(command, state="SIMULATED", execution_metadata={"simulated": True})
        assert same.status_code == 200
        assert (await h.ack(command)).status_code == 409
        saved = (await h.client.get(f"/api/v1/defense/actions/{action['id']}")).json()
        assert saved["status"] == "SIMULATED"
        assert saved["applied_at"] is None


@pytest.mark.asyncio
async def test_delivery_expiry_and_duplicate_manual_ownership() -> None:
    async with core_harness() as h:
        action = await h.block()
        duplicate = await h.client.post(
            "/api/v1/defense/actions",
            json={
                "node_id": h.node,
                "action_type": "BLOCK_IP_NFTABLES",
                "target_ip": action["target_ip"],
            },
        )
        assert duplicate.status_code == 409
        async with h.sessions() as db:
            row = await db.get(DefenseActionModel, UUID(action["id"]))
            assert row is not None
            row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            await db.commit()
        assert await h.heartbeat() == []
        saved = (await h.client.get(f"/api/v1/defense/actions/{action['id']}")).json()
        assert saved["status"] == "EXPIRED"


@pytest.mark.asyncio
async def test_operator_cancels_only_before_delivery() -> None:
    async with core_harness() as h:
        action = await h.block()
        for _ in range(2):
            response = await h.client.post(f"/api/v1/defense/actions/{action['id']}/cancel")
            assert response.status_code == 200 and response.json()["status"] == "CANCELLED"
        assert await h.heartbeat() == []
        next_action = await h.block()
        assert len(await h.heartbeat()) == 1
        assert (
            await h.client.post(f"/api/v1/defense/actions/{next_action['id']}/cancel")
        ).status_code == 409


@pytest.mark.asyncio
async def test_incident_tracks_delivery_and_execution_failures() -> None:
    from sentinelx_controller.modules.incidents.models import IncidentModel

    async with core_harness() as h:
        incident_id = uuid4()
        async with h.sessions() as db:
            db.add(
                IncidentModel(
                    id=incident_id,
                    project_id=UUID(h.project),
                    node_id=UUID(h.node),
                    title="Tấn công SYN Flood",
                    status="DETECTED",
                    severity="CRITICAL",
                    started_at=datetime.now(UTC),
                    summary="SYN: 200 · ACK: 1 · IP: 198.51.100.88",
                    correlation_key="network:198.51.100.88",
                )
            )
            await db.commit()

        expired_action = await h.block(
            incident_id=str(incident_id),
            target_ip="198.51.100.88",
        )
        for status in ("RESOLVED", "FALSE_POSITIVE"):
            premature = await h.client.patch(
                f"/api/v1/incidents/{incident_id}", json={"status": status}
            )
            assert premature.status_code == 409
        async with h.sessions() as db:
            row = await db.get(DefenseActionModel, UUID(expired_action["id"]))
            assert row is not None
            row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            await db.commit()

        assert await h.heartbeat() == []
        inc_delivery = (await h.client.get(f"/api/v1/incidents/{incident_id}")).json()
        assert inc_delivery["status"] == "DETECTED"
        assert inc_delivery["defense_status"] == "DELIVERY_FAILED"
        assert "lỗi tải lệnh:" in inc_delivery["summary"]

        retry_action = await h.block(
            incident_id=str(incident_id),
            target_ip="198.51.100.88",
        )
        command = (await h.heartbeat())[0]
        assert command["id"] == retry_action["id"]
        ack_res = await h.ack(command, state="FAILED", error_message="nftables rule rejected")
        assert ack_res.status_code == 200

        inc_exec = (await h.client.get(f"/api/v1/incidents/{incident_id}")).json()
        assert inc_exec["status"] == "DETECTED"
        assert inc_exec["defense_status"] == "EXECUTION_FAILED"
        assert "lỗi kích hoạt: nftables rule rejected" in inc_exec["summary"]


@pytest.mark.asyncio
async def test_manual_resource_recovery_is_rejected_without_privileged_executor() -> None:
    async with core_harness() as h:
        for action in ("RESTART_SERVICE", "CLEAR_OS_CACHE", "ADAPTIVE"):
            response = await h.client.post(
                "/api/v1/defense/actions",
                json={
                    "node_id": h.node,
                    "action_type": action,
                    "command_payload": {"service_name": "nginx"},
                },
            )
            assert response.status_code == 422, response.text
        assert (await h.client.get("/api/v1/defense/actions")).json()["items"] == []


@pytest.mark.asyncio
async def test_manual_block_rejects_project_whitelisted_ip() -> None:
    async with core_harness() as h:
        wl_resp = await h.client.post(
            f"/api/v1/projects/{h.project}/ip-whitelist",
            json={"ip_or_cidr": "203.0.113.0/24", "description": "Admin subnet"},
        )
        assert wl_resp.status_code == 201, wl_resp.text

        block_resp = await h.client.post(
            "/api/v1/defense/actions",
            json={
                "node_id": h.node,
                "action_type": "BLOCK_IP_NFTABLES",
                "target_ip": "203.0.113.42",
                "command_payload": {"duration_seconds": 300},
            },
        )
        assert block_resp.status_code == 422
        assert "whitelist" in block_resp.json()["detail"].lower()
