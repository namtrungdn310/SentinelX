"""Immediate and scheduled probes must not count one interval twice."""

import asyncio
from unittest.mock import AsyncMock

import pytest

from sentinelx_lb.config import BackendConfig, HealthCheckConfig
from sentinelx_lb.health import ActiveHealthChecker
from sentinelx_lb.pool import Backend, BackendPool


@pytest.mark.asyncio
async def test_overlapping_probe_cycles_are_coalesced(monkeypatch: pytest.MonkeyPatch) -> None:
    checker = ActiveHealthChecker(
        BackendPool.from_configs([BackendConfig(url="http://backend.test:8080")]),
        HealthCheckConfig(),
    )
    entered, release = asyncio.Event(), asyncio.Event()

    async def held_probe(backend: Backend) -> None:
        entered.set()
        await release.wait()

    probe = AsyncMock(side_effect=held_probe)
    monkeypatch.setattr(checker, "probe_backend", probe)
    first = asyncio.create_task(checker.probe_all())
    await asyncio.wait_for(entered.wait(), 1)
    await checker.probe_all()
    assert probe.await_count == 1
    release.set()
    await first
