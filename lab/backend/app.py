"""Mock Backend Workload Application for SentinelX Lab.

Provides:
- Identity endpoints showing round-robin load distribution.
- Healthcheck endpoint for Load Balancer probes.
- Controllable resource stress endpoints (CPU, Memory, Latency) for testing SentinelX detection.
"""

import asyncio
import gzip
import ipaddress
import json
import math
import mmap
import multiprocessing
import os
import signal
import socket
import struct
import sys
import tempfile
import time
from collections.abc import AsyncIterator
from multiprocessing.process import BaseProcess
from pathlib import Path

from aiohttp import web

HOSTNAME = socket.gethostname()
PORT = int(os.getenv("PORT", "8080"))
NODE_NAME = os.getenv("NODE_NAME", HOSTNAME)

REQUEST_COUNTER = 0
START_TIME = time.time()
JOB_SECONDS = 30
CACHE_MIB = 160


def catalog_page(page: int) -> bytes:
    """Generate a page of the lab's product catalog, for cold reads and preloading."""
    return json.dumps(  # chuyển dl dạng json
        [
            {"id": i, "name": f"Product {i}", "stock": i % 47, "price_cents": 99 + i % 5000}
            for i in range(page * 1024, (page + 1) * 1024)  # tạo từng trang, mỗi trang gồm 1024 sp
        ],
        separators=(",", ":"),
    ).encode()


def export_orders(directory: str, partition: int, deadline: float) -> None:
    """Stream independent order batches. Keep only the latest gzip per partition."""
    dest = Path(directory) / f"orders-{partition}.csv.gz"
    tmp = dest.with_suffix(".part")
    offset = partition * 10_000
    while time.monotonic() < deadline:
        rows = "".join(  # chuyển dl dạng csv
            f"{i},{i % 997},{i % 47 + 1},{(i * 71) % 100000}\n"
            for i in range(offset, offset + 10_000)  # tạo 10.000 dòng dl đơn hàng mẫu
        )
        # thêm tên cột rồi nén dl báo cáo.
        tmp.write_bytes(gzip.compress(("order_id,sku,quantity,total_cents\n" + rows).encode()))
        tmp.replace(dest)  # ghi lại thành tệp báo cáo
        offset += 20_000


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
        self.pages: dict[int, mmap.mmap] = {}
        self.warmup: asyncio.Task[None] | None = None
        self.restarting = False
        self.business_started: dict[str, float] = {}
        self.exports = tempfile.TemporaryDirectory(prefix="sentinelx-reports-")

    async def warm_catalog(self, size: int, lifetime: float) -> None:
        deadline = time.monotonic() + lifetime
        used = 0
        try:
            while used < size and time.monotonic() < deadline:
                page = len(self.pages)
                data = await asyncio.to_thread(catalog_page, page)  # func catalog_page
                if used + len(data) > size:
                    break
                block = mmap.mmap(-1, len(data))
                block.write(data)
                self.pages[page] = block
                used += len(data)
            await asyncio.sleep(max(0.0, deadline - time.monotonic()))
        finally:
            for block in self.pages.values():
                block.close()
            self.pages.clear()

    def active(self, kind: str) -> bool:
        if kind == "memory" and self.warmup and not self.warmup.done():
            return True
        processes = self.jobs.get(kind, [])
        alive = False
        for process in processes:
            if process.is_alive():
                alive = True
            else:
                process.join(timeout=0)
        return alive

    async def recover(self, operation: str, observed: float) -> dict[str, object]:
        async with self.lock:
            pid = os.getpid()
            if operation == "STATUS":
                return {"pid": pid, "cpu_running": self.active("cpu"), "pages": len(self.pages)}
            kind = {"RESTART_WORKLOAD": "cpu", "CLEAR_APP_CACHE": "memory"}.get(operation)
            if (
                not kind
                or self.restarting
                or not 0 <= time.time() - observed <= 20
                or observed < self.business_started.get(kind, math.inf)
                or not self.active(kind)
            ):
                return {"skipped": True}
            if kind == "cpu":
                if self.active("memory"):
                    return {"skipped": True}
                self.restarting = True
                # aiohttp handles SIGTERM and runs on_cleanup. systemd starts a new process.
                asyncio.get_running_loop().call_later(0.15, os.kill, pid, signal.SIGTERM)
                return {"accepted": True, "pid": pid}
            if not self.warmup or self.warmup.done() or not self.pages:
                return {"skipped": True}
            count = len(self.pages)
            self.warmup.cancel()
            await asyncio.gather(self.warmup, return_exceptions=True)
            return {"accepted": True, "pid": pid, "released_pages": count}

    async def stop(self) -> None:
        async with self.lock:
            if self.warmup:
                self.warmup.cancel()
                await asyncio.gather(self.warmup, return_exceptions=True)
                self.warmup = None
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
TRUSTED_LB = web.AppKey("trusted_lb", str)


def client_info(request: web.Request) -> dict[str, str | None]:
    """Report HTTP attribution separately from the peer observed by the kernel."""
    peer = request.remote
    client = peer
    forwarded = request.headers.getall("X-Forwarded-For", [])
    if peer and peer == request.app.get(TRUSTED_LB) and len(forwarded) == 1:
        try:
            client = str(ipaddress.ip_address(forwarded[0]))
        except ValueError:
            pass
    return {"client_ip": client, "peer_ip": peer}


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
            **client_info(request),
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


async def start_stress(request: web.Request, kind: str, *, business: bool = False) -> web.Response:
    if business and request.query:
        return web.json_response({"error": "This job uses a fixed resource budget"}, status=400)
    try:
        duration = float(request.query.get("duration", "20"))
        if not math.isfinite(duration) or not 1 <= duration <= 60:
            raise ValueError("duration must be 1..60 seconds")
        maximum = min(os.cpu_count() or 1, 32)
        workers = int(request.query.get("workers", str(maximum))) if kind == "cpu" else 1
        memory_mb = int(request.query.get("mb", "64")) if kind == "memory" else 0
        if business:
            duration = JOB_SECONDS
            workers = min(2, maximum) if kind == "cpu" else 1
            memory_mb = CACHE_MIB if kind == "memory" else 0
        if not 1 <= workers <= maximum:
            raise ValueError(f"workers must be 1..{maximum}")
        if kind == "memory" and not 1 <= memory_mb <= memory_limit_mb():
            raise ValueError(f"mb must be 1..{memory_limit_mb()} (available-memory safety limit)")
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=422)
    jobs = request.app[STRESS_KEY]
    async with jobs.lock:
        if jobs.restarting:
            raise web.HTTPServiceUnavailable()
        if jobs.active(kind) or (business and (jobs.active("cpu") or jobs.active("memory"))):
            return web.json_response({"error": f"A {kind} job is already running"}, status=409)
        if business:
            jobs.business_started[kind] = time.time()
        else:
            jobs.business_started.pop(kind, None)
        for previous in jobs.jobs.pop(kind, []):
            previous.close()
        processes: list[BaseProcess] = []
        try:
            if business and kind == "memory":
                jobs.warmup = asyncio.create_task(jobs.warm_catalog(memory_mb * 1024**2, duration))
            else:
                deadline = time.monotonic() + duration
                for index in range(workers):
                    args: tuple[object, ...] = (duration, memory_mb)
                    if business:
                        args = (jobs.exports.name, index, deadline)
                    child = multiprocessing.get_context("spawn").Process(
                        target=export_orders if business else stress_worker,
                        args=args,
                        daemon=True,
                    )
                    child.start()
                    processes.append(child)
        finally:
            jobs.jobs[kind] = processes
    return web.json_response(
        {
            "status": "started",
            "operation": request.path,
            **client_info(request),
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


async def export_handler(request: web.Request) -> web.Response:
    return await start_stress(request, "cpu", business=True)


async def preload_handler(request: web.Request) -> web.Response:
    return await start_stress(request, "memory", business=True)


async def read_catalog(request: web.Request) -> web.Response:
    data = request.app[STRESS_KEY].pages.get(0)
    return web.Response(
        body=data[:] if data else catalog_page(0),
        content_type="application/json",
        headers={"X-Cache": "HIT" if data else "MISS", "X-Node": NODE_NAME},
    )


async def latest_report(request: web.Request) -> web.Response:
    path = Path(request.app[STRESS_KEY].exports.name) / "orders-0.csv.gz"
    if not path.is_file():
        raise web.HTTPNotFound()
    return web.Response(body=path.read_bytes(), content_type="application/gzip")


async def stress_status_handler(request: web.Request) -> web.Response:
    jobs = request.app[STRESS_KEY]
    return web.json_response(
        {
            "cpu_running": jobs.active("cpu"),
            **client_info(request),
            "memory_running": jobs.active("memory"),
            "catalog_pages": len(jobs.pages),
            "cpu_worker_limit": min(os.cpu_count() or 1, 32),
            "memory_limit_mb": memory_limit_mb(),
            "node": NODE_NAME,
        }
    )


async def reset_stress_handler(request: web.Request) -> web.Response:
    await request.app[STRESS_KEY].stop()
    return web.json_response({"message": "All stress workers stopped", "node": NODE_NAME})


async def workload_control(app: web.Application) -> AsyncIterator[None]:
    """Linux only. Authorize the kernel-reported peer before parsing any request."""
    if sys.platform != "linux":
        raise RuntimeError("Workload control requires Linux")
    import pwd

    uid = pwd.getpwnam("sentinelx-agent").pw_uid
    path = Path("/run/sentinelx-demo-workload/control.sock")

    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            peer = writer.get_extra_info("socket")
            creds = peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
            if struct.unpack("3i", creds)[1] != uid:
                return
            async with asyncio.timeout(3):
                message = json.loads(await reader.readline())
                result = await app[STRESS_KEY].recover(
                    message["operation"], float(message["observed"])
                )
                writer.write(json.dumps(result).encode() + b"\n")
                await writer.drain()
        except (OSError, ValueError, TypeError, KeyError):
            return
        finally:
            writer.close()

    server = await asyncio.start_unix_server(serve, path=path, limit=2048)
    try:
        # Dynamically allocated unit user, private runtime directory, authenticated peer.
        path.chmod(0o666)
        yield
    finally:
        server.close()
        await server.wait_closed()
        path.unlink(missing_ok=True)


def create_app() -> web.Application:
    """Create web application."""
    app = web.Application()
    app[STRESS_KEY] = StressJobs()
    if trusted_lb := os.getenv("SENTINELX_LAB_TRUSTED_LB_IP"):
        app[TRUSTED_LB] = str(ipaddress.ip_address(trusted_lb))

    async def cleanup(application: web.Application) -> None:
        await application[STRESS_KEY].stop()
        application[STRESS_KEY].exports.cleanup()

    if os.getenv("SENTINELX_WORKLOAD_CONTROL") == "1":
        app.cleanup_ctx.append(workload_control)
    app.on_cleanup.append(cleanup)
    app.router.add_get("/stress/status", stress_status_handler)
    app.router.add_get("/", index_handler)
    app.router.add_get("/health", health_handler)
    app.router.add_post("/reports/orders/export", export_handler)
    app.router.add_get("/reports/orders/latest.csv.gz", latest_report)
    app.router.add_post("/catalog/preload", preload_handler)
    app.router.add_get("/catalog/products", read_catalog)
    app.router.add_post("/stress/cpu", cpu_stress_handler)
    app.router.add_post("/stress/memory", memory_stress_handler)
    app.router.add_post("/stress/reset", reset_stress_handler)
    return app


if __name__ == "__main__":
    app = create_app()
    web.run_app(app, host="0.0.0.0", port=PORT)
