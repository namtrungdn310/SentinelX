"""Exercise real child lifecycle without unbounded resource allocation."""

import asyncio

import pytest
from aiohttp.test_utils import TestClient, TestServer

from lab.backend.app import create_app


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
