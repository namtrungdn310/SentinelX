"""Exercise real child lifecycle without unbounded resource allocation."""

import asyncio
import gzip

import pytest
from aiohttp.test_utils import TestClient, TestServer

from lab.backend import app as workload
from lab.backend.app import create_app


@pytest.mark.asyncio
async def test_preload_is_bounded_serves_real_data_and_can_repeat(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(workload, "CACHE_MIB", 1)
    monkeypatch.setattr(workload, "JOB_SECONDS", 1)
    async with TestClient(TestServer(create_app())) as client:
        cold = await client.get("/catalog/products")
        assert cold.headers["X-Cache"] == "MISS"
        assert (await client.post("/catalog/preload?mb=1")).status == 400
        for _ in range(2):
            assert (await client.post("/catalog/preload")).status == 202
            assert (await client.post("/reports/orders/export")).status == 409
            await asyncio.sleep(0.2)
            hit = await client.get("/catalog/products")
            assert hit.headers["X-Cache"] == "HIT" and await hit.json() == await cold.json()
            await asyncio.sleep(1)
            assert (await client.get("/catalog/products")).headers["X-Cache"] == "MISS"


@pytest.mark.asyncio
async def test_export_produces_downloadable_report(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(workload, "JOB_SECONDS", 8)
    async with TestClient(TestServer(create_app())) as client:
        assert (await client.post("/reports/orders/export")).status == 202
        for _ in range(60):
            response = await client.get("/reports/orders/latest.csv.gz")
            if response.status == 200:
                rows = gzip.decompress(await response.read()).splitlines()
                assert rows[0] == b"order_id,sku,quantity,total_cents"
                assert len(rows) == 10_001
                break
            await asyncio.sleep(0.1)
        else:
            pytest.fail("No report produced")
        assert (await client.post("/stress/reset")).status == 200


@pytest.mark.asyncio
@pytest.mark.parametrize("trusted", [True, False])
async def test_client_ip_only_from_trusted_lb(
    monkeypatch: pytest.MonkeyPatch, trusted: bool,
) -> None:
    monkeypatch.setenv("SENTINELX_LAB_TRUSTED_LB_IP", "127.0.0.1" if trusted else "192.0.2.1")
    async with TestClient(TestServer(create_app())) as client:
        for path in ("/", "/stress/status"):
            response = await client.get(path, headers={"X-Forwarded-For": "192.0.2.4"})
            data = await response.json()
            assert data["peer_ip"] == "127.0.0.1"
            assert data["client_ip"] == ("192.0.2.4" if trusted else "127.0.0.1")
        response = await client.get("/", headers={"X-Forwarded-For": "192.0.2.1, 192.0.2.2"})
        assert (await response.json())["client_ip"] == "127.0.0.1"


@pytest.mark.asyncio
async def test_stress_validation_health_and_explicit_reset() -> None:
    async with TestClient(TestServer(create_app())) as client:
        for path in (
            "/stress/cpu?duration=nan",
            "/stress/cpu?duration=61",
            "/stress/cpu?workers=0",
            "/stress/memory?mb=-1",
            "/stress/memory?mb=1000000",
        ):
            response = await client.post(path)
            assert response.status == 422, await response.text()
        response = await client.post("/stress/cpu?duration=30&workers=1")
        assert response.status == 202
        duplicate = await client.post("/stress/cpu?duration=1&workers=1")
        assert duplicate.status == 409
        health = await asyncio.wait_for(client.get("/health"), 2)
        assert health.status == 200
        reset = await client.post("/stress/reset")
        assert reset.status == 200
        status = await (await client.get("/stress/status")).json()
        assert not status["cpu_running"] and not status["memory_running"]


@pytest.mark.asyncio
async def test_memory_job_exits_after_deadline_without_an_explicit_reset() -> None:
    async with TestClient(TestServer(create_app())) as client:
        started = await client.post("/stress/memory?duration=1&mb=1")
        assert started.status == 202
        running = await (await client.get("/stress/status")).json()
        assert running["memory_running"]
        for _ in range(50):
            await asyncio.sleep(0.1)
            status = await (await client.get("/stress/status")).json()
            if not status["memory_running"]:
                break
        assert not status["memory_running"]
