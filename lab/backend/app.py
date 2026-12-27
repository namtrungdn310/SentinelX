"""Mock Backend Workload Application for SentinelX Lab.

Provides:
- Identity endpoints showing round-robin load distribution.
- Healthcheck endpoint for Load Balancer probes.
- Controllable resource stress endpoints (CPU, Memory, Latency) for testing SentinelX detection.
"""

import asyncio
import math
import multiprocessing
import os
import socket
import time
from multiprocessing.process import BaseProcess
from pathlib import Path

from aiohttp import web

HOSTNAME = socket.gethostname()
PORT = int(os.getenv("PORT", "8080"))
NODE_NAME = os.getenv("NODE_NAME", HOSTNAME)

REQUEST_COUNTER = 0
START_TIME = time.time()


def stress_worker(duration: float, memory_mb: int) -> None:
    """Each child has an absolute deadline even if its HTTP caller disconnects."""
    deadline = time.monotonic() + duration
    if memory_mb:
        allocation = bytearray(b"X") * (memory_mb * 1024 * 1024)
        while time.monotonic() < deadline:
            time.sleep(min(0.1, max(0, deadline - time.monotonic())))
        del allocation
    else:
        while time.monotonic() < deadline:
            sum(x * x for x in range(10000))


class StressJobs:
    def __init__(self) -> None:
        self.jobs: dict[str, list[BaseProcess]] = {}
        self.lock = asyncio.Lock()

    def active(self, kind: str) -> bool:
        processes = self.jobs.get(kind, [])
        alive = False
        for process in processes:
            if process.is_alive():
                alive = True
            else:
                process.join(timeout=0)
        return alive

    async def stop(self) -> None:
        async with self.lock:
            processes = [process for group in self.jobs.values() for process in group]
            self.jobs.clear()
            for process in processes:
                if process.is_alive():
                    process.terminate()
            for process in processes:
                await asyncio.to_thread(process.join, 2)
                if process.is_alive():
                    process.kill()
                    await asyncio.to_thread(process.join, 2)
                process.close()


STRESS_KEY = web.AppKey("stress_jobs", StressJobs)


def memory_limit_mb() -> int:
    # Keep workload comfortably below host available memory; never allocate repeatedly.
    cap = max(1, min(int(os.getenv("SENTINELX_LAB_MAX_MEMORY_MB", "256")), 1024))
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                cap = max(1, min(cap, int(line.split()[1]) // 4096))
                break
        # Docker/systemd limits can be much smaller than /proc/meminfo's host total.
        for maximum, current in (
            ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory.current"),
            (
                "/sys/fs/cgroup/memory/memory.limit_in_bytes",
                "/sys/fs/cgroup/memory/memory.usage_in_bytes",
            ),
        ):
            try:
                limit = Path(maximum).read_text().strip()
                if limit != "max":
                    remaining = int(limit) - int(Path(current).read_text().strip())
                    cap = max(1, min(cap, remaining // (4 * 1024 * 1024)))
            except (OSError, ValueError):
                continue
        return cap
    except (OSError, ValueError):
        pass
    return min(cap, 64)


async def index_handler(request: web.Request) -> web.Response:
    """Return backend node details and request count."""
    global REQUEST_COUNTER
    REQUEST_COUNTER += 1

    return web.json_response(
        {
            "status": "online",
            "node_name": NODE_NAME,
            "hostname": HOSTNAME,
            "client_ip": request.remote,
            "request_counter": REQUEST_COUNTER,
            "uptime_seconds": round(time.time() - START_TIME, 2),
        }
    )


async def health_handler(_request: web.Request) -> web.Response:
    """Healthcheck endpoint for SentinelX Load Balancer."""
    return web.json_response(
        {
            "status": "healthy",
            "node": NODE_NAME,
        }
    )


async def start_stress(request: web.Request, kind: str) -> web.Response:
    try:
        duration = float(request.query.get("duration", "20"))
        if not math.isfinite(duration) or not 1 <= duration <= 60:
            raise ValueError("duration must be 1..60 seconds")
        maximum = min(os.cpu_count() or 1, 32)
        workers = int(request.query.get("workers", str(maximum))) if kind == "cpu" else 1
        memory_mb = int(request.query.get("mb", "64")) if kind == "memory" else 0
        if not 1 <= workers <= maximum:
            raise ValueError(f"workers must be 1..{maximum}")
        if kind == "memory" and not 1 <= memory_mb <= memory_limit_mb():
            raise ValueError(f"mb must be 1..{memory_limit_mb()} (available-memory safety limit)")
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=422)
    jobs = request.app[STRESS_KEY]
    async with jobs.lock:
        if jobs.active(kind):
            return web.json_response({"error": f"A {kind} job is already running"}, status=409)
        for previous in jobs.jobs.pop(kind, []):
            previous.close()
        processes: list[BaseProcess] = []
        try:
            for _ in range(workers):
                child = multiprocessing.get_context("spawn").Process(
                    target=stress_worker,
                    args=(duration, memory_mb),
                    daemon=True,
                )
                child.start()
                processes.append(child)
        finally:
            jobs.jobs[kind] = processes
    return web.json_response(
        {
            "status": "started",
            "kind": kind,
            "duration_seconds": duration,
            "workers": workers,
            "memory_mb": memory_mb,
            "node": NODE_NAME,
        },
        status=202,
    )


async def cpu_stress_handler(request: web.Request) -> web.Response:
    return await start_stress(request, "cpu")


async def memory_stress_handler(request: web.Request) -> web.Response:
    return await start_stress(request, "memory")


async def stress_status_handler(request: web.Request) -> web.Response:
    jobs = request.app[STRESS_KEY]
    return web.json_response(
        {
            "cpu_running": jobs.active("cpu"),
            "memory_running": jobs.active("memory"),
            "cpu_worker_limit": min(os.cpu_count() or 1, 32),
            "memory_limit_mb": memory_limit_mb(),
            "node": NODE_NAME,
        }
    )


async def reset_stress_handler(request: web.Request) -> web.Response:
    await request.app[STRESS_KEY].stop()
    return web.json_response({"message": "All stress workers stopped", "node": NODE_NAME})


def create_app() -> web.Application:
    """Create web application."""
    app = web.Application()
    app[STRESS_KEY] = StressJobs()

    async def cleanup(application: web.Application) -> None:
        await application[STRESS_KEY].stop()

    app.on_cleanup.append(cleanup)
    app.router.add_get("/stress/status", stress_status_handler)
    app.router.add_get("/", index_handler)
    app.router.add_get("/health", health_handler)
    app.router.add_post("/stress/cpu", cpu_stress_handler)
    app.router.add_post("/stress/memory", memory_stress_handler)
    app.router.add_post("/stress/reset", reset_stress_handler)
    return app


if __name__ == "__main__":
    app = create_app()
    web.run_app(app, host="0.0.0.0", port=PORT)
