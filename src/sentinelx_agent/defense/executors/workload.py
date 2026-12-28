"""Opt-in local recovery for the isolated Level 2 service only."""

import asyncio
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import aiohttp

from sentinelx_agent.collectors.real import read_service_memory
from sentinelx_agent.defense.executors.base import BaseDefenseExecutor, ExecutionResult
from sentinelx_common.contracts.command_parameters import WORKLOAD_UNIT, normalize_command
from sentinelx_common.contracts.defense import AgentCommandContract

SOCKET = Path("/run/sentinelx-demo-workload/control.sock")
CGROUP = Path("/sys/fs/cgroup/system.slice") / WORKLOAD_UNIT


class WorkloadExecutor(BaseDefenseExecutor):
    """No privileged shell, process signalling or external network operations."""

    def available(self) -> bool:
        return SOCKET.is_socket() and CGROUP.is_dir()

    async def _request(self, operation: str, observed: float = 0) -> dict[str, Any]:
        if sys.platform != "linux":
            raise RuntimeError("Workload control requires Linux")
        async with asyncio.timeout(4):
            reader, writer = await asyncio.open_unix_connection(str(SOCKET), limit=2048)
            try:
                writer.write(
                    json.dumps({"operation": operation, "observed": observed}).encode() + b"\n"
                )
                await writer.drain()
                response = json.loads(await reader.readline())
                if not isinstance(response, dict):
                    raise ValueError("Invalid control response")
                return response
            finally:
                writer.close()
                await writer.wait_closed()

    async def _healthy(self) -> bool:
        port = int(os.getenv("SENTINELX_WORKLOAD_PORT", "8080"))
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=1)) as session:
            async with session.get(f"http://127.0.0.1:{port}/health", allow_redirects=False) as r:
                return r.status == 200 and (await r.json()).get("status") == "healthy"

    async def execute(self, command: AgentCommandContract) -> ExecutionResult:
        action = command.action_type
        normalize_command(action, command.target_ip, command.command_payload)
        observed = datetime.fromisoformat(command.command_payload["observed_at"]).timestamp()
        metadata: dict[str, Any] = {
            "executor": "service_recovery",
            "action": action,
            "target": WORKLOAD_UNIT,
        }
        if action == "CLEAR_APP_CACHE":
            before = read_service_memory(WORKLOAD_UNIT)
            if not before or before.percent < 85:
                return ExecutionResult(success=True, metadata={**metadata, "skipped": True})
            metadata["before_bytes"] = before.current_bytes
        elif action != "RESTART_WORKLOAD":
            raise ValueError("Unknown workload operation")
        result = await self._request(action, observed)
        if result.get("skipped"):
            return ExecutionResult(success=True, metadata={**metadata, "skipped": True})
        old_pid = result.get("pid")
        if not result.get("accepted") or not old_pid:
            return ExecutionResult(
                success=False, error_message="Local service refused recovery", metadata=metadata
            )
        metadata["previous_pid"] = old_pid
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            await asyncio.sleep(0.25)
            try:
                current = await self._request("STATUS")
                pid = current.get("pid")
                if not pid or not await self._healthy():
                    continue
                if action == "RESTART_WORKLOAD":
                    if pid == old_pid or current.get("cpu_running") is not False:
                        continue
                else:
                    after = read_service_memory(WORKLOAD_UNIT)
                    if (
                        pid != old_pid
                        or current.get("pages") != 0
                        or not after
                        or after.percent >= 85
                    ):
                        continue
                    metadata["after_bytes"] = after.current_bytes
                    metadata["released_pages"] = result["released_pages"]
                return ExecutionResult(
                    success=True, metadata={**metadata, "verified": True, "pid": pid}
                )
            except (OSError, TimeoutError, aiohttp.ClientError, ValueError):
                continue
        return ExecutionResult(
            success=False, error_message="Workload recovery not verified", metadata=metadata
        )
