"""Integration tests for Realtime WebSocket API."""

import asyncio
from collections.abc import AsyncGenerator, Generator
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from sentinelx_agent.collectors.real import RealResourceCollector
from sentinelx_controller.app import create_app
from sentinelx_controller.config import ControllerSettings, DatabaseSettings
from sentinelx_controller.infrastructure.database.base import Base
from sentinelx_controller.infrastructure.database.session import get_db_session
from sentinelx_controller.infrastructure.realtime import get_realtime_hub, reset_realtime_hub
from sentinelx_controller.infrastructure.realtime.activity import Activity
from sentinelx_controller.infrastructure.realtime.hub import RealtimeHub
from sentinelx_controller.modules.detection.models import DetectionEventModel


@pytest.fixture
def app_with_db() -> Generator[FastAPI, None, None]:
    """Create test application with in-memory SQLite and isolated RealtimeHub."""
    reset_realtime_hub()
    hub = RealtimeHub()

    test_db_url = "sqlite+aiosqlite:///:memory:"
    engine = create_async_engine(test_db_url, echo=False)

    async def init_models() -> None:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(init_models())

    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    settings = ControllerSettings(
        environment="testing",
        service_name="test-sentinelx-controller",
        database=DatabaseSettings(url=test_db_url),
    )
    app = create_app(settings=settings)
    app.state.qa_sessions = session_factory

    async def override_get_db_session() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides[get_db_session] = override_get_db_session
    app.dependency_overrides[get_realtime_hub] = lambda: hub

    yield app

    reset_realtime_hub()


def test_websocket_ping_pong_protocol(app_with_db: FastAPI) -> None:
    """Test WebSocket accepts connection and responds to ping with pong."""
    client = TestClient(app_with_db)

    with client.websocket_connect("/api/v1/ws") as ws:
        # Check status endpoint reflects connection
        status_resp = client.get("/api/v1/ws/status")
        assert status_resp.status_code == 200
        assert status_resp.json()["active_connections"] == 1

        # Send ping message
        ws.send_json({"event": "ping"})
        response = ws.receive_json()

        assert response["event"] == "pong"
        assert "timestamp" in response

    # After closing, active connections count updates
    status_after = client.get("/api/v1/ws/status")
    assert status_after.status_code == 200
    assert status_after.json()["active_connections"] == 0


def test_dashboard_notifications_after_success(app_with_db: FastAPI) -> None:
    client = TestClient(app_with_db)
    with (
        client.websocket_connect("/api/v1/ws") as first,
        client.websocket_connect("/api/v1/ws") as second,
    ):

        def expect(scope: str, *, admin: bool = False) -> None:
            for ws in (first, second):
                ws.send_json({"event": "ping"})
                message = ws.receive_json()
                assert message["event"] == "dashboard_changed"
                assert message["data"] == {"scope": scope}
                if admin:
                    notice = ws.receive_json()
                    assert notice["event"] == "admin_action"
                    assert notice["data"]["project_id"] == project
                assert ws.receive_json()["event"] == "pong"

        project = client.post("/api/v1/projects", json={"name": "Two clients"}).json()["project_id"]
        expect("inventory")
        node = client.post("/api/v1/nodes/provision", json={"project_id": project})
        assert node.status_code == 201
        expect("inventory")
        path = f"/api/v1/projects/{project}"
        assert client.put(path + "/settings", json={"active_profile": "balanced"}).is_success
        expect("settings", admin=True)
        assert client.post(path + "/defense-policies/seed-defaults").is_success
        expect("policies", admin=True)
        history = client.get(path + "/activity").json()
        assert len(history) == 2
        assert all(item["event"] == "admin_action" for item in history)
        assert client.post(path + "/defense-policies/seed-defaults").is_success
        expect("policies")
        assert client.get(path + "/activity").json() == history
        missing = "/api/v1/nodes/00000000-0000-0000-0000-000000000000"
        assert client.delete(missing).status_code == 404
        for ws in (first, second):
            ws.send_json({"event": "ping"})
            assert ws.receive_json()["event"] == "pong"


def test_rename_reaches_dashboard_without_connection_activity(app_with_db: FastAPI) -> None:
    client = TestClient(app_with_db)
    project = client.post("/api/v1/projects", json={"name": "Labels"}).json()["project_id"]
    node = client.post(
        "/api/v1/nodes",
        json={"project_id": project, "hostname": "host-1", "ip_address": "10.0.1.25"},
    ).json()["node_id"]
    with client.websocket_connect("/api/v1/ws") as ws:
        for label in ("Hà Nội", None):
            result = client.patch(f"/api/v1/nodes/{node}", json={"display_name": label})
            assert result.status_code == 200
            ws.send_json({"event": "ping"})
            message = ws.receive_json()
            assert message["event"] == "node_renamed"
            assert message["data"] == {
                "project_id": project,
                "node_id": node,
                "display_name": label,
            }
            assert ws.receive_json()["event"] == "pong"
    assert client.get(f"/api/v1/projects/{project}/activity").json() == []


@pytest.mark.parametrize("source", ["fixture", "real", "unavailable"])
def test_realtime_metric_broadcast_to_websocket(
    app_with_db: FastAPI, source: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Test full Milestone F9 vertical slice:

    1. Connect dashboard client via WebSocket
    2. Register project, node, and enroll agent via REST API
    3. Agent pushes telemetry metrics via POST /api/v1/telemetry/metrics
    4. Connected WebSocket immediately receives metric_update event with sample data
    """
    client = TestClient(app_with_db)

    # 1. Register project, node, and enroll agent
    p_res = client.post("/api/v1/projects", json={"name": "Realtime-Project"})
    assert p_res.status_code == 201
    project_id = p_res.json()["project_id"]

    n_res = client.post(
        "/api/v1/nodes",
        json={
            "project_id": project_id,
            "hostname": "realtime-node-01",
            "ip_address": "10.0.1.25",
        },
    )
    assert n_res.status_code == 201
    node_id = n_res.json()["node_id"]

    token_res = client.post(
        f"/api/v1/nodes/{node_id}/enrollment-tokens",
        json={"expires_in_hours": 1},
    )
    raw_token = token_res.json()["enrollment_token"]

    enroll_res = client.post(
        "/api/v1/nodes/enroll",
        json={
            "node_id": node_id,
            "enrollment_token": raw_token,
            "agent_version": "0.1.0",
            "hostname": "realtime-node-01",
        },
    )
    assert enroll_res.status_code == 200
    agent_id = enroll_res.json()["agent_id"]

    # The enrollment happened before the first WebSocket connection.
    path = f"/api/v1/projects/{project_id}/activity"
    history = client.get(path).json()
    assert len(history) == 1
    assert history[0]["event"] == "node_status"
    assert history[0]["data"] == {
        "project_id": project_id,
        "node_id": node_id,
        "previous_status": "unenrolled",
        "status": "online",
    }
    assert client.get(path, params={"limit": 51}).status_code == 422
    other = client.post("/api/v1/projects", json={"name": "Other"}).json()["project_id"]
    assert client.get(f"/api/v1/projects/{other}/activity").json() == []

    # 2. Connect dashboard WebSocket client
    with client.websocket_connect("/api/v1/ws") as ws:
        # 3. Agent posts metric batch
        now = datetime.now(UTC)
        batch_payload = {
            "node_id": node_id,
            "agent_id": agent_id,
            "sequence": 1,
            "sent_at": now.isoformat(),
            "samples": [
                {
                    "observed_at": now.isoformat(),
                    "cpu_percent": 68.5,
                    "memory_percent": 82.0,
                    "disk_percent": 45.0,
                    "network_rx_bytes": 10240,
                    "network_tx_bytes": 4096,
                }
            ],
        }

        if source != "fixture":
            if source == "unavailable":

                def unavailable_network() -> None:
                    raise OSError("Network counters unavailable")

                monkeypatch.setattr("psutil.net_io_counters", unavailable_network)
            collector = RealResourceCollector(
                disk_path="/sentinelx-m1-missing-mount" if source == "unavailable" else None
            )
            batch_payload["samples"] = [collector.collect().model_dump(mode="json")]

        metric_res = client.post("/api/v1/telemetry/metrics", json=batch_payload)
        assert metric_res.status_code == 200
        assert metric_res.json()["processed_count"] == 1

        # 4. WebSocket client receives realtime broadcast message
        ws_msg = ws.receive_json()
        assert ws_msg["event"] == "metric_update"
        assert "timestamp" in ws_msg
        assert ws_msg["data"]["node_id"] == node_id
        assert len(ws_msg["data"]["samples"]) == 1
        sample_received = ws_msg["data"]["samples"][0]
        expected = batch_payload["samples"][0]
        for field in [
            "cpu_percent",
            "memory_percent",
            "disk_percent",
            "network_rx_bytes",
            "network_tx_bytes",
        ]:
            assert sample_received[field] == expected[field]
        query = client.get(f"/api/v1/telemetry/nodes/{node_id}/metrics")
        assert query.status_code == 200
        persisted = query.json()["samples"][0]
        for field in [
            "cpu_percent",
            "memory_percent",
            "disk_percent",
            "network_rx_bytes",
            "network_tx_bytes",
        ]:
            assert persisted[field] == expected[field]
        if source == "unavailable":
            assert persisted["disk_percent"] is None
            assert persisted["network_rx_bytes"] is None
            assert persisted["network_tx_bytes"] is None

    # A real sample can legitimately trigger a separate resource incident on this host.
    after = client.get(path).json()
    assert [item for item in after if item["event"] == "node_status"] == history
    assert all(item["event"] != "metric_update" for item in after)
    if source == "fixture":
        assert after == history


def test_project_journal_cursor_and_scope(app_with_db: FastAPI) -> None:
    client = TestClient(app_with_db)
    base = "/api/v1/projects"
    project = client.post(base, json={"name": "Journal"}).json()["project_id"]
    other = client.post(base, json={"name": "Separate"}).json()["project_id"]
    node = client.post(
        "/api/v1/nodes",
        json={"project_id": project, "hostname": "journal-1", "ip_address": "10.0.1.27"},
    ).json()["node_id"]
    at = datetime(2026, 12, 27, 15, 12, 0, 123456, tzinfo=UTC)
    path = f"{base}/{project}/journal"

    async def seed() -> None:
        async with app_with_db.state.qa_sessions() as session:
            for _ in range(5):
                session.add(
                    Activity(
                        project_id=UUID(project),
                        occurred_at=at,
                        event="admin_action",
                        data={"id": str(uuid4()), "message": "change"},
                    )
                )
                session.add(
                    DetectionEventModel(
                        node_id=UUID(node),
                        detected_at=at,
                        detector_name="cpu_threshold_detector",
                        severity="HIGH",
                        details={},
                        confidence_score=1,
                    )
                )
            await session.commit()

    asyncio.run(seed())
    assert client.get(path, params={"before_id": node}).status_code == 422
    assert client.get(f"{base}/{other}/journal").json()["items"] == []
    assert client.get(f"{base}/{other}/journal", params={"node_id": node}).status_code == 404
    assert len(client.get(path, params={"node_id": node}).json()["items"]) == 5
    assert not client.get(path, params={"since": "2026-12-28T00:00:00+07:00"}).json()["items"]
    page = client.get(path, params={"limit": 3}).json()
    rows = page["items"]
    assert len(rows) == 3
    assert client.put(f"{base}/{project}/settings", json={"active_profile": "balanced"}).is_success
    while cursor := page["next_cursor"]:
        page = client.get(
            path, params={"limit": 3, "before": cursor["at"], "before_id": cursor["key"]}
        ).json()
        rows.extend(page["items"])
        assert len(rows) <= 10
    assert len({row["data"]["record_id"] for row in rows}) == 10
    assert {row["event"] for row in rows} == {"admin_action", "detection_alert"}
