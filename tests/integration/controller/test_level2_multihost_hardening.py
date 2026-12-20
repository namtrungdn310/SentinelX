"""Regression tests for Level-2 non-Docker Multi-Host hardening."""

import importlib.util
import ipaddress
import sys
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType
from unittest.mock import AsyncMock

import pytest

from sentinelx_agent.client import ControllerClient, ControllerClientError
from sentinelx_agent.collectors.real import RealResourceCollector
from sentinelx_agent.config import AgentSettings
from sentinelx_agent.defense.processor import CommandProcessor
from sentinelx_common.contracts.defense import (
    AgentCommandContract,
    CommandAckRequest,
    DefenseActionStatus,
)
from sentinelx_common.contracts.network import NetworkFeature, NetworkWindow
from sentinelx_common.utils.network import extract_unicast_ip_cidr
from sentinelx_controller.modules.detection.engine import DetectionEngine
from tests.core_helpers import core_harness

ROOT = Path(__file__).resolve().parents[3]


def _load_manage_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "agent_manage_level2_test", ROOT / "deploy/agent/manage.py"
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["agent_manage_level2_test"] = module
    spec.loader.exec_module(module)
    return module


def test_extract_unicast_ip_cidr_rejects_hostnames_and_wildcards() -> None:
    assert extract_unicast_ip_cidr("http://100.64.0.10:8088") == "100.64.0.10/32"
    assert extract_unicast_ip_cidr("192.168.1.50") == "192.168.1.50/32"
    assert extract_unicast_ip_cidr("http://[2001:db8::1]:8000") == "2001:db8::1/128"
    assert extract_unicast_ip_cidr("0.0.0.0") is None
    assert extract_unicast_ip_cidr("127.0.0.1") is None
    assert extract_unicast_ip_cidr("testserver") is None
    assert extract_unicast_ip_cidr("http://localhost:8088") is None


def test_cgroup_reader_skips_interactive_user_slice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cgroup_text = "0::/user.slice/user-1000.slice/user@1000.service/app.slice\n"

    def fake_open_user(path: str, *args: object, **kwargs: object) -> object:
        f = tmp_path / "cgroup_user"
        f.write_text(cgroup_text, encoding="utf-8")
        return f.open(encoding="utf-8")

    monkeypatch.setattr("builtins.open", fake_open_user)
    assert RealResourceCollector._read_cgroup_service(1234) is None

    svc_text = "0::/system.slice/postgresql@16-main.service\n"

    def fake_open_svc(path: str, *args: object, **kwargs: object) -> object:
        f = tmp_path / "cgroup_svc"
        f.write_text(svc_text, encoding="utf-8")
        return f.open(encoding="utf-8")

    monkeypatch.setattr("builtins.open", fake_open_svc)
    assert RealResourceCollector._read_cgroup_service(5678) == "postgresql@16-main.service"


def test_manage_helpers_seed_controller_cidr_and_validate_iface() -> None:
    manager = _load_manage_module()
    cidrs = manager.build_protected_cidrs(
        "http://100.90.12.34:8000", ["192.168.56.1/32", "100.90.12.34/32"]
    )
    assert "127.0.0.0/8" in cidrs
    assert "100.90.12.34/32" in cidrs
    assert "192.168.56.1/32" in cidrs
    assert manager.validate_interface_name("tailscale0") == "tailscale0"
    with pytest.raises(ValueError, match="interface"):
        manager.validate_interface_name("eth0; rm -rf /")


def test_network_detection_preserves_cooldown_when_vm_clock_is_ahead() -> None:
    engine = DetectionEngine(cooldown_seconds=60, future_skew_seconds=300)
    node_id = uuid.uuid4()
    controller_now = datetime.now(UTC)
    vm_t1 = controller_now + timedelta(seconds=90)
    w1 = NetworkWindow(
        window_id=uuid.uuid4(),
        interface="tailscale0",
        window_start=vm_t1 - timedelta(seconds=10),
        window_end=vm_t1,
        features=[
            NetworkFeature(
                source_ip=ipaddress.ip_address("198.51.100.99"),
                destination_ip=ipaddress.ip_address("100.64.0.21"),
                protocol="tcp",
                direction="inbound",
                packet_count=120,
                byte_count=7200,
                syn_count=120,
                ack_count=0,
                destination_ports=[80],
            )
        ],
    )
    events1, state1 = engine.evaluate_network_state(node_id, [w1], {}, now=controller_now)
    assert len(events1) == 1

    vm_t2 = vm_t1 + timedelta(seconds=5)
    w2 = w1.model_copy(
        update={
            "window_id": uuid.uuid4(),
            "window_start": vm_t2 - timedelta(seconds=10),
            "window_end": vm_t2,
        }
    )
    events2, state2 = engine.evaluate_network_state(
        node_id, [w2], state1, now=controller_now + timedelta(seconds=5)
    )
    assert events2 == []
    assert "syn_flood_detector:198.51.100.99" in state2["network_alerts"]


@pytest.mark.asyncio
async def test_command_processor_retires_permanent_422_ack(tmp_path: Path) -> None:
    settings = AgentSettings(
        node_id=str(uuid.uuid4()),
        identity_path=tmp_path / "identity.json",
        command_journal_path=tmp_path / "commands.sqlite3",
    )
    processor = CommandProcessor(settings=settings)
    now = datetime.now(UTC)
    cmd = AgentCommandContract(
        id=str(uuid.uuid4()),
        node_id=settings.node_id or "",
        action_type="ALERT_ONLY",
        target_ip=None,
        command_payload={},
        created_at=now,
        expires_at=now + timedelta(seconds=60),
        delivery_token="tok-123",
    )
    processor.journal.reserve(cmd)
    ack = CommandAckRequest(
        action_id=cmd.id,
        status=DefenseActionStatus.SKIPPED,
        node_id=cmd.node_id,
        agent_id=str(uuid.uuid4()),
        delivery_token="tok-123",
        executed_at=now,
    )
    processor.journal.complete(cmd.id, ack)
    assert len(processor.journal.pending()) == 1

    client = AsyncMock(spec=ControllerClient)
    client.ack_defense_action.side_effect = ControllerClientError(422, "Invalid ACK timestamp")
    await processor._send_ack(ack, client)
    assert processor.journal.pending() == []


@pytest.mark.asyncio
async def test_lb_host_protected_and_manual_unblock_resets_cooldown() -> None:
    async with core_harness() as h:
        seed_res = await h.client.post(
            f"/api/v1/projects/{h.project}/defense-policies/seed-defaults"
        )
        assert seed_res.status_code == 200
        policies = seed_res.json()["items"]
        mem_pol = next(p for p in policies if p["event_type"] == "memory_exhaustion_detector")
        assert mem_pol["action_type"] == "CLEAR_OS_CACHE"

        # Configure active LB endpoint at 100.64.0.10:8088
        patch_proj = await h.client.patch(
            f"/api/v1/projects/{h.project}",
            json={
                "load_balancer": {
                    "enabled": True,
                    "lb_url": "http://100.64.0.10:8088",
                    "algorithm": "round_robin",
                    "health_path": "/health",
                    "health_interval_seconds": 3,
                    "failure_threshold": 3,
                    "success_threshold": 2,
                }
            },
        )
        assert patch_proj.status_code == 200

        now = datetime.now(UTC)
        # 1. Traffic from LB IP (100.64.0.10) must NEVER produce a firewall block
        lb_win = NetworkWindow(
            window_id=uuid.uuid4(),
            interface="tailscale0",
            window_start=now - timedelta(seconds=20),
            window_end=now - timedelta(seconds=10),
            features=[
                NetworkFeature(
                    source_ip=ipaddress.ip_address("100.64.0.10"),
                    destination_ip=ipaddress.ip_address("192.0.2.10"),
                    protocol="tcp",
                    direction="inbound",
                    packet_count=300,
                    byte_count=18000,
                    syn_count=300,
                    ack_count=0,
                    destination_ports=[8080],
                )
            ],
        )
        ing_lb = await h.client.post(
            "/api/v1/telemetry/network-features",
            json={
                "node_id": h.node,
                "agent_id": h.agent,
                "sequence": 1,
                "sent_at": now.isoformat(),
                "windows": [lb_win.model_dump(mode="json")],
            },
        )
        assert ing_lb.status_code == 200
        actions_after_lb = (await h.client.get("/api/v1/defense/actions")).json()["items"]
        assert actions_after_lb == []

        # Manual block against LB host IP must also fail-closed with 422
        manual_lb = await h.client.post(
            "/api/v1/defense/actions",
            json={
                "node_id": h.node,
                "action_type": "BLOCK_IP_NFTABLES",
                "target_ip": "100.64.0.10",
                "command_payload": {"duration_seconds": 300},
            },
        )
        assert manual_lb.status_code == 422

        # 2. Real attacker IP (203.0.113.77) IS blocked, unblocked, and IMMEDIATELY re-blocked
        atk_win1 = NetworkWindow(
            window_id=uuid.uuid4(),
            interface="tailscale0",
            window_start=now - timedelta(seconds=10),
            window_end=now,
            features=[
                NetworkFeature(
                    source_ip=ipaddress.ip_address("203.0.113.77"),
                    destination_ip=ipaddress.ip_address("192.0.2.10"),
                    protocol="tcp",
                    direction="inbound",
                    packet_count=250,
                    byte_count=15000,
                    syn_count=250,
                    ack_count=0,
                    destination_ports=[8080],
                )
            ],
        )
        await h.client.post(
            "/api/v1/telemetry/network-features",
            json={
                "node_id": h.node,
                "agent_id": h.agent,
                "sequence": 2,
                "sent_at": now.isoformat(),
                "windows": [atk_win1.model_dump(mode="json")],
            },
        )
        hb1 = (
            await h.client.post(
                "/api/v1/nodes/heartbeat",
                json={
                    "node_id": h.node,
                    "agent_id": h.agent,
                    "sequence": 1,
                    "sent_at": now.isoformat(),
                    "command_protocol_version": 2,
                    "supported_actions": ["BLOCK_IP_NFTABLES", "UNBLOCK_IP_NFTABLES"],
                },
            )
        ).json()
        assert len(hb1["commands"]) == 1
        cmd1 = hb1["commands"][0]
        ack1 = await h.client.post(
            f"/api/v1/defense/actions/{cmd1['id']}/ack",
            json={
                "action_id": cmd1["id"],
                "status": "APPLIED",
                "node_id": h.node,
                "agent_id": h.agent,
                "delivery_token": cmd1["delivery_token"],
                "executed_at": now.isoformat(),
                "execution_metadata": {"executor": "nftables"},
            },
        )
        assert ack1.status_code == 200

        # Operator manually triggers unblock
        rev = await h.client.post(
            f"/api/v1/recovery/actions/{cmd1['id']}/revert",
            json={"reason": "MANUAL_UNBLOCK"},
        )
        assert rev.status_code == 201
        hb2 = (
            await h.client.post(
                "/api/v1/nodes/heartbeat",
                json={
                    "node_id": h.node,
                    "agent_id": h.agent,
                    "sequence": 2,
                    "sent_at": now.isoformat(),
                    "command_protocol_version": 2,
                    "supported_actions": ["BLOCK_IP_NFTABLES", "UNBLOCK_IP_NFTABLES"],
                },
            )
        ).json()
        unblock_cmd = hb2["commands"][0]
        assert unblock_cmd["action_type"] == "UNBLOCK_IP_NFTABLES"
        ack_unblock = await h.client.post(
            f"/api/v1/defense/actions/{unblock_cmd['id']}/ack",
            json={
                "action_id": unblock_cmd["id"],
                "status": "APPLIED",
                "node_id": h.node,
                "agent_id": h.agent,
                "delivery_token": unblock_cmd["delivery_token"],
                "executed_at": now.isoformat(),
                "execution_metadata": {"executor": "nftables"},
            },
        )
        assert ack_unblock.status_code == 200

        # Re-attack 5 seconds later must immediately authorize a new BLOCK_IP_NFTABLES!
        later = now + timedelta(seconds=5)
        atk_win2 = atk_win1.model_copy(
            update={
                "window_id": uuid.uuid4(),
                "window_start": later - timedelta(seconds=10),
                "window_end": later,
            }
        )
        await h.client.post(
            "/api/v1/telemetry/network-features",
            json={
                "node_id": h.node,
                "agent_id": h.agent,
                "sequence": 3,
                "sent_at": later.isoformat(),
                "windows": [atk_win2.model_dump(mode="json")],
            },
        )
        hb3 = (
            await h.client.post(
                "/api/v1/nodes/heartbeat",
                json={
                    "node_id": h.node,
                    "agent_id": h.agent,
                    "sequence": 3,
                    "sent_at": later.isoformat(),
                    "command_protocol_version": 2,
                    "supported_actions": ["BLOCK_IP_NFTABLES", "UNBLOCK_IP_NFTABLES"],
                },
            )
        ).json()
        assert len(hb3["commands"]) == 1
        assert hb3["commands"][0]["action_type"] == "BLOCK_IP_NFTABLES"


@pytest.mark.asyncio
async def test_preset_inheritance_high_sensitivity_and_node_ip_lifecycle() -> None:
    async with core_harness() as h:
        # Set project preset to high_sensitivity
        put_set = await h.client.put(
            f"/api/v1/projects/{h.project}/settings",
            json={"active_profile": "high_sensitivity", "updated_by": "qa@sentinelx.local"},
        )
        assert put_set.status_code == 200

        # Newly registered node inherits high_sensitivity automatically
        new_node_res = await h.client.post(
            "/api/v1/nodes",
            json={
                "project_id": h.project,
                "hostname": "ubuntu-vm-02",
                "ip_address": "100.64.0.22",
            },
        )
        assert new_node_res.status_code == 201
        new_node = new_node_res.json()
        assert (
            new_node["agent_capabilities"]["settings"]["active_profile"] == "high_sensitivity"
        )

        # Heartbeat on existing node delivers high_sensitivity network window/step (6s / 2s)
        now = datetime.now(UTC)
        hb = (
            await h.client.post(
                "/api/v1/nodes/heartbeat",
                json={
                    "node_id": h.node,
                    "agent_id": h.agent,
                    "sequence": 1,
                    "sent_at": now.isoformat(),
                    "command_protocol_version": 2,
                },
            )
        ).json()
        assert hb["next_interval_seconds"] == 3
        assert hb["telemetry_interval_seconds"] == 2.0
        assert hb["network_window_seconds"] == 6
        assert hb["network_step_seconds"] == 2

        # 12 scanned ports in 10s triggers PortScan under high_sensitivity (threshold=10 < 15)
        scan_win = NetworkWindow(
            window_id=uuid.uuid4(),
            interface="tailscale0",
            window_start=now - timedelta(seconds=10),
            window_end=now,
            features=[
                NetworkFeature(
                    source_ip=ipaddress.ip_address("198.51.100.55"),
                    destination_ip=ipaddress.ip_address("192.0.2.10"),
                    protocol="tcp",
                    direction="inbound",
                    packet_count=12,
                    byte_count=720,
                    syn_count=12,
                    ack_count=0,
                    destination_ports=list(range(1001, 1013)),
                )
            ],
        )
        await h.client.post(
            "/api/v1/telemetry/network-features",
            json={
                "node_id": h.node,
                "agent_id": h.agent,
                "sequence": 1,
                "sent_at": now.isoformat(),
                "windows": [scan_win.model_dump(mode="json")],
            },
        )
        dets = (
            await h.client.get("/api/v1/detection-events", params={"node_id": h.node})
        ).json()["items"]
        assert any(d["detector_name"] == "port_scan_detector" for d in dets)

        # Update node IP address, reject invalid IP, then delete node cleanly
        bad_ip = await h.client.patch(
            f"/api/v1/nodes/{new_node['node_id']}",
            json={"ip_address": "not-an-ip"},
        )
        assert bad_ip.status_code == 422

        upd_ip = await h.client.patch(
            f"/api/v1/nodes/{new_node['node_id']}",
            json={"hostname": "ubuntu-vm-02-ts", "ip_address": "100.64.0.99"},
        )
        assert upd_ip.status_code == 200
        assert upd_ip.json()["ip_address"] == "100.64.0.99"

        del_res = await h.client.delete(f"/api/v1/nodes/{new_node['node_id']}")
        assert del_res.status_code == 204
        gone = await h.client.get(f"/api/v1/nodes/{new_node['node_id']}")
        assert gone.status_code == 404
