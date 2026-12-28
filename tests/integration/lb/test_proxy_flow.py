"""Integration tests for SentinelX HTTP Reverse Proxy and Load Balancer flow."""

from collections.abc import AsyncGenerator

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from sentinelx_lb.config import BackendConfig, LBAlgorithm, LBSettings
from sentinelx_lb.server import create_app
from sentinelx_lb.traffic import Subscriber


@pytest.fixture
async def mock_upstream_a() -> AsyncGenerator[TestServer, None]:
    """Mock upstream backend server A."""
    app = web.Application()

    async def handle_ping(_request: web.Request) -> web.Response:
        return web.json_response({"server": "backend_a", "status": "ok"})

    async def handle_echo(request: web.Request) -> web.Response:
        body = await request.json()
        headers = dict(request.headers)
        return web.json_response({
            "server": "backend_a",
            "received_body": body,
            "received_headers": headers,
        })

    app.router.add_get("/ping", handle_ping)
    app.router.add_post("/echo", handle_echo)

    server = TestServer(app)
    await server.start_server()
    yield server
    await server.close()


@pytest.fixture
async def mock_upstream_b() -> AsyncGenerator[TestServer, None]:
    """Mock upstream backend server B."""
    app = web.Application()

    async def handle_ping(_request: web.Request) -> web.Response:
        return web.json_response({"server": "backend_b", "status": "ok"})

    app.router.add_get("/ping", handle_ping)

    server = TestServer(app)
    await server.start_server()
    yield server
    await server.close()


@pytest.mark.asyncio
async def test_lb_health_and_status_endpoints() -> None:
    """Verify /health and /lb/status management routes on Load Balancer."""
    settings = LBSettings(
        backends=[BackendConfig(url="http://10.0.1.1:8000", name="srv1")],
        algorithm=LBAlgorithm.ROUND_ROBIN,
    )
    app = create_app(settings=settings)
    client = TestClient(TestServer(app))
    await client.start_server()

    try:
        # 1. Health check
        res_health = await client.get("/health")
        assert res_health.status == 200
        health_data = await res_health.json()
        assert health_data["status"] == "healthy"
        assert health_data["service"] == "sentinelx-lb"

        # 2. Status inspection
        res_status = await client.get("/lb/status")
        assert res_status.status == 200
        status_data = await res_status.json()
        assert status_data["algorithm"] == "round_robin"
        assert status_data["pool"]["total_backends"] == 1
        assert status_data["pool"]["healthy_backends"] == 1
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_proxy_round_robin_distribution(
    mock_upstream_a: TestServer,
    mock_upstream_b: TestServer,
) -> None:
    """Verify Round Robin alternates traffic across backend A and backend B."""
    settings = LBSettings(
        backends=[
            BackendConfig(url=f"http://127.0.0.1:{mock_upstream_a.port}", name="upstream-a"),
            BackendConfig(url=f"http://127.0.0.1:{mock_upstream_b.port}", name="upstream-b"),
        ],
        algorithm=LBAlgorithm.ROUND_ROBIN,
    )
    app = create_app(settings=settings)
    client = TestClient(TestServer(app))
    await client.start_server()

    try:
        # Request 1 -> Backend A
        r1 = await client.get("/ping")
        assert r1.status == 200
        assert (await r1.json())["server"] == "backend_a"

        # Request 2 -> Backend B
        r2 = await client.get("/ping")
        assert r2.status == 200
        assert (await r2.json())["server"] == "backend_b"

        # Request 3 -> Backend A (loop)
        r3 = await client.get("/ping")
        assert r3.status == 200
        assert (await r3.json())["server"] == "backend_a"

        # Request 4 -> Backend B (loop)
        r4 = await client.get("/ping")
        assert r4.status == 200
        assert (await r4.json())["server"] == "backend_b"

        # Check telemetry stats on pool
        stats_res = await client.get("/lb/status")
        stats = (await stats_res.json())["pool"]
        assert stats["total_requests"] == 4
        assert stats["total_success"] == 4
        assert stats["total_in_flight"] == 0  # All released cleanly
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_proxy_headers_and_body_forwarding(mock_upstream_a: TestServer) -> None:
    """Verify proxy forwards JSON payload, adds X-Forwarded-*, and strips hop-by-hop headers."""
    settings = LBSettings(
        backends=[BackendConfig(url=f"http://127.0.0.1:{mock_upstream_a.port}")],
    )
    app = create_app(settings=settings)
    client = TestClient(TestServer(app))
    await client.start_server()

    try:
        custom_payload = {"action": "scale_up", "instances": 3}
        resp = await client.post(
            "/echo",
            json=custom_payload,
            headers={
                "X-Custom-Client": "Agent-007",
                "Connection": "close",
                "Upgrade": "websocket",
            },
        )
        assert resp.status == 200
        data = await resp.json()

        # Body forwarded correctly
        assert data["received_body"] == custom_payload

        # Hop-by-hop stripped
        rcv_headers = data["received_headers"]
        assert "upgrade" not in [k.lower() for k in rcv_headers]

        # Standard proxy headers injected
        assert "x-forwarded-for" in [k.lower() for k in rcv_headers]
        assert "x-forwarded-proto" in [k.lower() for k in rcv_headers]
        assert "x-forwarded-host" in [k.lower() for k in rcv_headers]
        assert rcv_headers.get("X-Custom-Client") == "Agent-007"
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_proxy_empty_pool_returns_503() -> None:
    """Verify proxy returns 503 Service Unavailable when no healthy backends exist."""
    settings = LBSettings(backends=[])
    app = create_app(settings=settings)
    client = TestClient(TestServer(app))
    await client.start_server()

    try:
        resp = await client.get("/any/route")
        assert resp.status == 503
        data = await resp.json()
        assert data["error"] == "Service Unavailable"
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_proxy_unreachable_backend_returns_502() -> None:
    """Verify proxy returns 502 Bad Gateway when upstream server refuses connection."""
    # Port 59999 is unbound on localhost
    settings = LBSettings(backends=[BackendConfig(url="http://127.0.0.1:59999")])
    app = create_app(settings=settings)
    client = TestClient(TestServer(app))
    await client.start_server()

    try:
        resp = await client.get("/ping")
        assert resp.status == 502
        data = await resp.json()
        assert data["error"] == "Bad Gateway"

        # Error count should be recorded in pool stats
        stats_res = await client.get("/lb/status")
        stats = (await stats_res.json())["pool"]
        assert stats["total_errors"] == 1
        assert stats["total_in_flight"] == 0  # In-flight must still be 0!
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_proxy_preserves_multi_set_cookie_without_cross_client_leakage() -> None:
    """Multiple Set-Cookie headers stay intact and proxy never shares cookies across clients."""
    upstream_app = web.Application()

    async def login(request: web.Request) -> web.Response:
        resp = web.json_response(
            {
                "forwarded_proto": request.headers.get("X-Forwarded-Proto"),
                "saw_cookie": request.headers.get("Cookie"),
            }
        )
        resp.headers.add("Set-Cookie", "sid=abc123; Path=/; HttpOnly")
        resp.headers.add("Set-Cookie", "csrf=xyz789; Path=/")
        return resp

    upstream_app.router.add_get("/login", login)
    upstream_server = TestServer(upstream_app)
    await upstream_server.start_server()

    settings = LBSettings(
        backends=[BackendConfig(url=f"http://127.0.0.1:{upstream_server.port}")],
    )
    app = create_app(settings=settings)
    lb_server = TestServer(app)
    client_a = TestClient(lb_server)
    client_b = TestClient(lb_server)
    await client_a.start_server()
    await client_b.start_server()

    try:
        r1 = await client_a.get("/login", headers={"X-Forwarded-Proto": "https"})
        assert r1.status == 200
        cookies = r1.headers.getall("Set-Cookie")
        assert len(cookies) == 2
        assert any("sid=abc123" in c for c in cookies)
        assert any("csrf=xyz789" in c for c in cookies)
        data1 = await r1.json()
        assert data1["forwarded_proto"] == "http"

        # Independent client without Cookie header must NOT inherit client_a's cookies from LB
        r2 = await client_b.get("/login")
        data2 = await r2.json()
        assert data2["saw_cookie"] is None
    finally:
        await client_b.close()
        await client_a.close()
        await upstream_server.close()


@pytest.mark.asyncio
async def test_ingress_is_authenticated_and_rebuilds_identity(mock_upstream_a: TestServer) -> None:
    secret = "test-only-" * 4
    settings = LBSettings(
        backends=[BackendConfig(url=f"http://127.0.0.1:{mock_upstream_a.port}")],
        ingress_token=secret,
    )
    async with TestClient(TestServer(create_app(settings))) as client:
        headers = {
            "X-Real-IP": "192.0.2.3",
            "X-Forwarded-For": "192.0.2.4",
            "Forwarded": "for=192.0.2.5",
            "X-SentinelX-Ingress": "ignored",
        }
        for token, expected in [("ignored", "127.0.0.1"), (secret, "192.0.2.4")]:
            headers["X-SentinelX-Ingress"] = token
            response = await client.post("/echo", headers=headers, json={})
            assert response.status == 200
            received = (await response.json())["received_headers"]
            assert received["X-Forwarded-For"] == received["X-Real-IP"] == expected
            assert "Forwarded" not in received
            assert "X-SentinelX-Ingress" not in received
        headers["X-Forwarded-For"] = "192.0.2.4, 192.0.2.6"
        assert (await client.post("/echo", headers=headers, json={})).status == 400


def test_traffic_burst_is_bounded_and_counted_per_destination() -> None:
    reader = Subscriber()
    for _ in range(500):
        reader.record("a")
        reader.record("b")
    routes = reader.take()
    assert routes == [("a", 1), ("b", 1)] * 8 + [("a", 492), ("b", 492)]
    assert reader.take() == []


async def test_traffic_requires_admin_and_matching_owner() -> None:
    app = create_app(LBSettings(backends=[], admin_token="test-token"))
    headers = {"Authorization": "Bearer test-token"}
    async with TestClient(TestServer(app)) as client:
        url = "/lb/admin/traffic?project_id=wrong"
        assert (await client.get(url)).status == 401
        claimed = await client.put(
            "/lb/admin/config", headers=headers, json={"owner_project_id": "demo"}
        )
        assert claimed.status == 200
        assert (await client.get(url, headers=headers)).status == 409
