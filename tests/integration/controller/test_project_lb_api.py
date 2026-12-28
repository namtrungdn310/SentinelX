"""Integration tests for Controller per-project dynamic Load Balancer APIs."""

import asyncio
import json
from collections.abc import AsyncGenerator

import aiohttp
import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from sentinelx_controller.app import create_app as create_controller_app
from sentinelx_controller.config import ControllerSettings, DatabaseSettings
from sentinelx_controller.infrastructure.database.base import Base
from sentinelx_controller.infrastructure.database.session import get_db_session
from sentinelx_controller.infrastructure.realtime import get_realtime_hub
from sentinelx_controller.maintenance import reconcile_load_balancers
from sentinelx_controller.modules.projects.lb_coordinator import _relay_traffic
from sentinelx_lb.config import HealthCheckConfig, LBAlgorithm, LBSettings
from sentinelx_lb.server import create_app as create_lb_app


@pytest.fixture
async def live_lb_server() -> AsyncGenerator[str, None]:
    """Run a live in-process sentinelx_lb instance for Controller sync verification."""
    lb_app = create_lb_app(
        LBSettings(
            backends=[],
            algorithm=LBAlgorithm.ROUND_ROBIN,
            admin_token="ctrl-sync-secret",
            health_check=HealthCheckConfig(enabled=False),
        )
    )
    server = TestServer(lb_app)
    await server.start_server()
    yield str(server.make_url("")).rstrip("/")
    await server.close()


@pytest.fixture
async def dummy_backend() -> AsyncGenerator[tuple[str, int], None]:
    async def _health(_req: web.Request) -> web.Response:
        return web.json_response({"ok": True})

    async def _serve(_req: web.Request) -> web.Response:
        return web.Response(text="web")

    app = web.Application()
    app.router.add_get("/", _serve)
    app.router.add_get("/health", _health)
    server = TestServer(app)
    await server.start_server()
    assert server.host is not None and server.port is not None
    yield server.host, server.port
    await server.close()


@pytest.fixture
async def worker_backend() -> AsyncGenerator[tuple[str, int], None]:
    async def _serve(_req: web.Request) -> web.Response:
        return web.Response(text="worker")

    app = web.Application()
    app.router.add_get("/", _serve)
    app.router.add_get("/health", _serve)
    async with TestServer(app, host="127.0.0.2") as server:
        assert server.host is not None and server.port is not None
        yield server.host, server.port


@pytest.fixture
async def controller_app() -> AsyncGenerator[FastAPI, None]:
    test_db_url = "sqlite+aiosqlite:///:memory:"
    engine = create_async_engine(test_db_url, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    session_factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    settings = ControllerSettings(
        environment="testing",
        service_name="test-sentinelx-controller-lb",
        database=DatabaseSettings(url=test_db_url),
        lb_admin_token="ctrl-sync-secret",
    )
    app = create_controller_app(settings=settings)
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
    yield app
    await engine.dispose()


@pytest.mark.asyncio
async def test_controller_per_project_dynamic_lb_lifecycle(
    controller_app: FastAPI,
    live_lb_server: str,
    dummy_backend: tuple[str, int],
    worker_backend: tuple[str, int],
) -> None:
    host_ip, backend_port = dummy_backend
    transport = ASGITransport(app=controller_app)

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Create a Type-1 standalone project (LB disabled by default)
        p_standalone = await client.post(
            "/api/v1/projects",
            json={"name": "DB Standalone", "description": "Single node monitoring"},
        )
        assert p_standalone.status_code == 201
        standalone_id = p_standalone.json()["project_id"]
        assert p_standalone.json()["load_balancer"]["enabled"] is False

        disabled_status = await client.get(f"/api/v1/projects/{standalone_id}/load-balancer")
        assert disabled_status.status_code == 200
        assert disabled_status.json()["sync_status"] == "disabled"

        # 2. Enable LB on the project afterward and attach live LB URL
        enable_res = await client.put(
            f"/api/v1/projects/{standalone_id}/load-balancer",
            json={
                "enabled": True,
                "lb_url": live_lb_server,
                "algorithm": "round_robin",
                "health_path": "/health",
                "health_interval_seconds": 3.0,
                "failure_threshold": 3,
                "success_threshold": 2,
            },
        )
        assert enable_res.status_code == 200
        assert enable_res.json()["reachable"] is True
        assert enable_res.json()["sync_status"] == "synced"

        # 3. Register two nodes with distinct IPs: one standalone, one lb_backend
        n1_res = await client.post(
            "/api/v1/nodes",
            json={
                "project_id": standalone_id,
                "hostname": "worker-standalone",
                "ip_address": worker_backend[0],
                "lb_role": "standalone",
            },
        )
        assert n1_res.status_code == 201
        n1_id = n1_res.json()["node_id"]

        n2_res = await client.post(
            "/api/v1/nodes",
            json={
                "project_id": standalone_id,
                "hostname": "web-backend-01",
                "ip_address": host_ip,
                "lb_role": "lb_backend",
                "lb_backend_port": backend_port,
            },
        )
        assert n2_res.status_code == 201
        n2_id = n2_res.json()["node_id"]

        # Runtime status from LB must now have web-backend-01 in pool
        lb_status = await client.get(f"/api/v1/projects/{standalone_id}/load-balancer")
        assert lb_status.status_code == 200
        status_json = lb_status.json()
        assert status_json["total_backends"] == 1
        assert status_json["backends"][0]["node_id"] == n2_id
        assert status_json["backends"][0]["url"].endswith(f":{backend_port}")
        renamed = await client.patch(f"/api/v1/nodes/{n2_id}", json={"display_name": "Web 01"})
        assert renamed.status_code == 200
        current = (await client.get(f"/api/v1/projects/{standalone_id}/load-balancer")).json()
        for field in ("node_id", "url", "name"):
            assert current["backends"][0][field] == status_json["backends"][0][field]

        # 4. Promote worker-standalone to lb_backend via PATCH /nodes/{id}
        promote_res = await client.patch(
            f"/api/v1/nodes/{n1_id}",
            json={"lb_role": "lb_backend", "lb_backend_port": worker_backend[1]},
        )
        assert promote_res.status_code == 200
        assert promote_res.json()["lb_role"] == "lb_backend"

        # Subscribe before the algorithm switch. No historical requests or probes.
        project_url = f"/api/v1/projects/{standalone_id}"
        lb_url = f"{project_url}/load-balancer"

        async def wait_ready(count: int) -> None:
            async with asyncio.timeout(6):
                while (await client.get(lb_url)).json()["routable_backends"] != count:
                    await asyncio.sleep(0.03)

        async def route(expected_status: int = 200) -> str:
            async with aiohttp.ClientSession() as proxy:
                async with proxy.get(live_lb_server + "/") as response:
                    assert response.status == expected_status
                    return await response.text()

        await wait_ready(2)
        await route()
        backends = (await client.get(lb_url)).json()["backends"]
        traffic = _relay_traffic(
            live_lb_server, standalone_id, {"Authorization": "Bearer ctrl-sync-secret"},
            {b["url"]: b["node_id"] for b in backends},
        )
        assert await anext(traffic) == "data: []\n\n"

        async def assert_dispatches(count: int, expected: set[str]) -> None:
            destinations = {"worker": n1_id, "web": n2_id}
            actual = [await route() for _ in range(count)]
            assert set(actual) == expected
            events: list[list[object]] = []
            async with asyncio.timeout(2):
                while len(events) < count:
                    events.extend(json.loads((await anext(traffic)).removeprefix("data: ")))
            assert events == [[destinations[name], 1] for name in actual]

        await assert_dispatches(3, {"worker", "web"})

        # 5. Switch algorithm via Controller API
        algo_res = await client.patch(
            f"/api/v1/projects/{standalone_id}/load-balancer/algorithm",
            json={"algorithm": "least_in_flight"},
        )
        assert algo_res.status_code == 200
        assert algo_res.json()["algorithm"] == "least_in_flight"
        assert algo_res.json()["total_backends"] == 2

        await assert_dispatches(2, {"worker", "web"})

        # 6. Drain n1 from Controller API
        drain_res = await client.post(
            f"/api/v1/projects/{standalone_id}/load-balancer/backends/{n1_id}/state",
            json={"enabled": False},
        )
        assert drain_res.status_code == 200
        drained = next(b for b in drain_res.json()["backends"] if b["node_id"] == n1_id)
        assert drained["admin_enabled"] is False
        assert drained["is_healthy"] is True
        await assert_dispatches(2, {"web"})
        refused = await client.post(f"{lb_url}/backends/{n2_id}/state", json={"enabled": False})
        assert refused.status_code == 409
        journal = (await client.get(f"{project_url}/journal")).json()["items"]
        changes = [e["data"] for e in journal if e["event"] == "admin_action"]
        assert any("Least In-Flight" in e["message"] for e in changes)
        assert [e["node_id"] for e in changes if "tạm rút" in e["message"]] == [n1_id]
        assert "ctrl-sync-secret" not in str(changes)
        await assert_dispatches(1, {"web"})

        # 7. Exercise the Dashboard PATCH path, including preserving manual drain.
        config = (await client.get(project_url)).json()["load_balancer"]
        for enabled in (False, True):
            toggle = await client.patch(
                project_url,
                json={
                    "load_balancer": {**config, "enabled": enabled},
                    "expected_load_balancer": config,
                },
            )
            assert toggle.status_code == 200, toggle.text
            config = toggle.json()["load_balancer"]
            assert config["enabled"] is enabled
            if not enabled:
                assert toggle.json()["lb_endpoint"] is None
                assert (await client.get(lb_url)).json()["sync_status"] == "disabled"
                await route(503)
                async with asyncio.timeout(2):
                    assert await anext(traffic, None) is None
        await wait_ready(1)
        assert [await route(), await route()] == ["web", "web"]
        resumed = await client.post(f"{lb_url}/backends/{n1_id}/state", json={"enabled": True})
        assert resumed.status_code == 200
        await wait_ready(2)
        assert {await route(), await route()} == {"worker", "web"}


@pytest.mark.asyncio
async def test_controller_fails_soft_when_lb_unreachable(controller_app: FastAPI) -> None:
    transport = ASGITransport(app=controller_app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        p_res = await client.post(
            "/api/v1/projects",
            json={
                "name": "Offline LB Project",
                "load_balancer": {
                    "enabled": True,
                    "lb_url": "http://127.0.0.1:59999",
                    "algorithm": "round_robin",
                    "health_path": "/health",
                    "health_interval_seconds": 3.0,
                    "failure_threshold": 3,
                    "success_threshold": 2,
                },
            },
        )
        assert p_res.status_code == 201
        project_id = p_res.json()["project_id"]

        status_res = await client.get(f"/api/v1/projects/{project_id}/load-balancer")
        assert status_res.status_code == 200
        body = status_res.json()
        assert body["enabled"] is True
        assert body["reachable"] is False
        assert body["sync_status"] == "unreachable"


@pytest.mark.asyncio
async def test_controller_uses_system_default_lb_url_when_project_url_is_null(
    controller_app: FastAPI,
    live_lb_server: str,
) -> None:
    controller_app.state.settings.default_lb_url = live_lb_server
    transport = ASGITransport(app=controller_app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        p_res = await client.post(
            "/api/v1/projects",
            json={
                "name": "System Default LB Project",
                "load_balancer": {
                    "enabled": True,
                    "lb_url": None,
                    "algorithm": "least_in_flight",
                },
            },
        )
        assert p_res.status_code == 201
        project_id = p_res.json()["project_id"]

        status_res = await client.post(f"/api/v1/projects/{project_id}/load-balancer/sync")
        assert status_res.status_code == 200
        body = status_res.json()
        assert body["enabled"] is True
        assert body["reachable"] is True
        assert body["sync_status"] == "synced"
        assert body["lb_url"] == live_lb_server
        assert body["algorithm"] == "least_in_flight"

        # Disabling LB must clear pool on live sentinelx_lb too
        disable_res = await client.put(
            f"/api/v1/projects/{project_id}/load-balancer",
            json={
                "enabled": False,
                "lb_url": live_lb_server,
                "algorithm": "least_in_flight",
            },
        )
        assert disable_res.status_code == 200
        assert disable_res.json()["sync_status"] == "disabled"

        async with aiohttp.ClientSession() as http_client:
            async with http_client.get(f"{live_lb_server}/lb/status") as lb_resp:
                lb_body = await lb_resp.json()
                assert lb_body["pool"]["total_backends"] == 0
                assert lb_body["health_check"]["enabled"] is False


@pytest.mark.asyncio
async def test_exclusive_owner_and_background_reconciliation_preserve_drain(
    controller_app: FastAPI,
    live_lb_server: str,
    dummy_backend: tuple[str, int],
) -> None:
    transport = ASGITransport(app=controller_app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        config = {"enabled": True, "lb_url": live_lb_server}
        first = await client.post(
            "/api/v1/projects", json={"name": "Owner", "load_balancer": config}
        )
        assert first.status_code == 201
        project = first.json()["project_id"]
        duplicate = await client.post(
            "/api/v1/projects", json={"name": "Other", "load_balancer": config}
        )
        assert duplicate.status_code == 409
        # GET must not claim the live LB, even though the desired config is enabled.
        pending = (await client.get(f"/api/v1/projects/{project}/load-balancer")).json()
        assert pending["sync_status"] == "pending"
        async with aiohttp.ClientSession() as raw:
            response = await raw.get(live_lb_server + "/lb/status")
            assert (await response.json())["owner_project_id"] is None
        host, port = dummy_backend
        added = await client.post(
            "/api/v1/nodes",
            json={
                "project_id": project,
                "hostname": "backend",
                "ip_address": host,
                "lb_role": "lb_backend",
                "lb_backend_port": port,
            },
        )
        assert added.status_code == 201, added.text
        node = added.json()["node_id"]
        drained = await client.post(
            f"/api/v1/projects/{project}/load-balancer/backends/{node}/state",
            json={"enabled": False, "force": True},
        )
        assert drained.status_code == 200, drained.text
        assert drained.json()["backends"][0]["admin_enabled"] is False
        assert drained.json()["routable_backends"] == 0
        # Simulate lost pool/checker state, then reconcile without any Dashboard requests.
        async with aiohttp.ClientSession() as raw:
            response = await raw.put(
                live_lb_server + "/lb/admin/config",
                json={
                    "owner_project_id": project,
                    "backends": [],
                    "health_check": {"enabled": False, "path": "/wrong"},
                },
                headers={"Authorization": "Bearer ctrl-sync-secret"},
            )
            assert response.status == 200
        assert (
            await reconcile_load_balancers(
                controller_app.state.settings,
                controller_app.state.qa_sessions,
                get_realtime_hub(),
            )
            == 1
        )
        async with aiohttp.ClientSession() as raw:
            response = await raw.get(live_lb_server + "/lb/status")
            restored = await response.json()
            async with asyncio.timeout(6):
                while restored["pool"]["healthy_backends"] != 1:
                    await asyncio.sleep(0.03)
                    response = await raw.get(live_lb_server + "/lb/status")
                    restored = await response.json()
        assert restored["health_check"]["enabled"] is True
        assert restored["health_check"]["path"] == "/health"
        assert restored["pool"]["backends"][0]["admin_enabled"] is False
        assert restored["pool"]["routable_backends"] == 0
        assert restored["pool"]["healthy_backends"] == 1
        # Release requires successful cleanup; another project can then claim it.
        disabled = await client.put(
            f"/api/v1/projects/{project}/load-balancer", json={"enabled": False}
        )
        assert disabled.status_code == 200
        claimed = await client.post(
            "/api/v1/projects", json={"name": "New owner", "load_balancer": config}
        )
        assert claimed.status_code == 201, claimed.text


@pytest.mark.asyncio
async def test_dashboard_save_switches_live_routing_with_a_request_in_flight(
    controller_app: FastAPI, live_lb_server: str
) -> None:
    """Exercise the dashboard PATCH, including a switch back before the first GET completes."""
    controller_app.state.settings.default_lb_url = live_lb_server
    release = asyncio.Event()

    async def serve(request: web.Request) -> web.StreamResponse:
        response = web.StreamResponse(headers={"X-Target": request.host})
        await response.prepare(request)
        if request.path == "/hold":
            await release.wait()
        await response.write_eof()
        return response

    def backend(host: str) -> TestServer:
        app = web.Application()
        app.router.add_get("/{path:.*}", serve)
        return TestServer(app, host=host)

    async with (
        backend("127.0.0.1") as first,
        backend("127.0.0.2") as second,
        AsyncClient(transport=ASGITransport(app=controller_app), base_url="http://test") as client,
        aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as proxy,
    ):
        created = await client.post(
            "/api/v1/projects", json={"name": "Switch", "load_balancer": {"enabled": True}}
        )
        assert created.status_code == 201
        project_id = created.json()["project_id"]
        url = f"/api/v1/projects/{project_id}"
        for index, server in enumerate((first, second)):
            node = await client.post(
                "/api/v1/nodes",
                json={
                    "project_id": project_id,
                    "hostname": f"switch-{index}",
                    "ip_address": server.host,
                    "lb_role": "lb_backend",
                    "lb_backend_port": server.port,
                },
            )
            assert node.status_code == 201, node.text

        async def switch(algorithm: str, count: int) -> None:
            original = (await client.get(url)).json()["load_balancer"]
            desired = {**original, "algorithm": algorithm}
            saved = await client.patch(
                url, json={"load_balancer": desired, "expected_load_balancer": original}
            )
            assert saved.status_code == 200, saved.text
            assert (await client.get(url)).json()["load_balancer"] == desired
            runtime = (await client.get(f"{url}/load-balancer")).json()
            assert runtime["sync_status"] == "synced"
            assert runtime["algorithm"] == algorithm
            assert runtime["total_in_flight"] == 1
            assert runtime["total_requests"] == count

        async def target() -> str:
            async with proxy.get(live_lb_server + "/") as response:
                assert response.status == 200
                await response.read()
                return response.headers["X-Target"]

        async with asyncio.timeout(6):
            while (await client.get(f"{url}/load-balancer")).json()["routable_backends"] != 2:
                await asyncio.sleep(0.03)

        async with proxy.get(live_lb_server + "/hold") as held:
            try:
                busy = held.headers["X-Target"]
                idle = await target()
                assert idle != busy
                await switch("least_in_flight", 2)
                assert [await target() for _ in range(3)] == [idle, idle, idle]
                await switch("round_robin", 5)
                assert [await target() for _ in range(4)] == [busy, idle, busy, idle]
            finally:
                release.set()
            await held.read()
        final = (await client.get(f"{url}/load-balancer")).json()
        assert final["total_in_flight"] == 0
        assert final["total_success"] == 9


@pytest.mark.asyncio
async def test_lb_form_rejects_stale_save_before_sync(
    controller_app: FastAPI, live_lb_server: str
) -> None:
    controller_app.state.settings.default_lb_url = live_lb_server
    transport = ASGITransport(app=controller_app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        created = await client.post(
            "/api/v1/projects", json={"name": "Shared", "load_balancer": {"enabled": True}}
        )
        url = f"/api/v1/projects/{created.json()['project_id']}"
        original = created.json()["load_balancer"]
        changed = {**original, "algorithm": "least_in_flight", "failure_threshold": 5}
        saved = await client.patch(
            url, json={"load_balancer": changed, "expected_load_balancer": original}
        )
        assert saved.status_code == 200
        stale = await client.patch(
            url,
            json={
                "name": "Stale",
                "expected_load_balancer": original,
                "load_balancer": {**original, "enabled": False},
            },
        )
        assert stale.status_code == 409
        current = (await client.get(url)).json()
        assert current["load_balancer"] == changed
        assert current["name"] == "Shared"
        runtime = (await client.get(f"{url}/load-balancer")).json()
        assert runtime["algorithm"] == "least_in_flight"
        assert runtime["health_check"]["failure_threshold"] == 5
        assert runtime["enabled"]


@pytest.mark.asyncio
async def test_system_lb_address_is_managed_even_when_disabled(controller_app: FastAPI) -> None:
    controller_app.state.settings.default_lb_url = "http://lb.test:8080"
    transport = ASGITransport(app=controller_app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        custom = {"enabled": False, "lb_url": "http://other.test:8080"}
        data = {"name": "Override", "load_balancer": custom}
        assert (await client.post("/api/v1/projects", json=data)).status_code == 403
        created = await client.post("/api/v1/projects", json={"name": "Managed"})
        url = f"/api/v1/projects/{created.json()['project_id']}"
        assert (await client.patch(url, json=data)).status_code == 403
        assert (await client.put(f"{url}/load-balancer", json=custom)).status_code == 403
        for path in ("//example.test", "http://example.test", "/a b", "/a#b"):
            result = await client.patch(url, json={"load_balancer": {"health_path": path}})
            assert result.status_code == 422
        controller_app.state.settings.allow_custom_lb_urls = True
        assert (await client.post("/api/v1/projects", json=data)).status_code == 201
