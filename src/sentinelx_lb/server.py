"""Aiohttp application factory and route registration for SentinelX Load Balancer."""

import asyncio
import logging
import secrets
from dataclasses import dataclass
from typing import Any

from aiohttp import ClientSession, DummyCookieJar, web
from pydantic import BaseModel, ConfigDict, ValidationError

from sentinelx_lb.balancer import LoadBalancer
from sentinelx_lb.config import BackendConfig, HealthCheckConfig, LBAlgorithm, LBSettings
from sentinelx_lb.health import ActiveHealthChecker
from sentinelx_lb.pool import BackendPool
from sentinelx_lb.proxy import ReverseProxyHandler
from sentinelx_lb.traffic import TrafficFeed

logger = logging.getLogger("sentinelx_lb.server")


SETTINGS_KEY = web.AppKey("settings", LBSettings)
POOL_KEY = web.AppKey("pool", BackendPool)
BALANCER_KEY = web.AppKey("balancer", LoadBalancer)
CLIENT_SESSION_KEY = web.AppKey("client_session", ClientSession)
PROXY_HANDLER_KEY = web.AppKey("proxy_handler", ReverseProxyHandler)
HEALTH_CHECKER_KEY = web.AppKey("health_checker", ActiveHealthChecker)
TRAFFIC_KEY = web.AppKey("traffic", TrafficFeed)
CONFIG_LOCK_KEY = web.AppKey("config_lock", asyncio.Lock)


@dataclass
class ControlState:
    owner_project_id: str | None = None


OWNER_KEY = web.AppKey("control_state", ControlState)


class ConfigUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    algorithm: LBAlgorithm | None = None
    backends: list[BackendConfig] | None = None
    health_check: HealthCheckConfig | None = None
    owner_project_id: str | None = None
    release_owner: bool = False


async def health_check(_request: web.Request) -> web.Response:
    """Return health status of the Load Balancer daemon itself."""
    return web.json_response(
        {
            "status": "healthy",
            "service": "sentinelx-lb",
            "version": "0.1.0",
        }
    )


async def lb_status(request: web.Request) -> web.Response:
    """Return current operational state and pool telemetry."""
    balancer = request.app[BALANCER_KEY]
    pool = request.app[POOL_KEY]
    settings = request.app[SETTINGS_KEY]

    return web.json_response(
        {
            "status": "active",
            "service": "sentinelx-lb",
            "algorithm": balancer.algorithm.value,
            "owner_project_id": request.app[OWNER_KEY].owner_project_id,
            "listen_host": settings.host,
            "listen_port": settings.port,
            "health_check": {
                "enabled": settings.health_check.enabled,
                "path": settings.health_check.path,
                "interval_seconds": settings.health_check.interval_seconds,
                "failure_threshold": settings.health_check.failure_threshold,
                "success_threshold": settings.health_check.success_threshold,
            },
            "pool": pool.stats(),
        }
    )


async def proxy_dispatcher(request: web.Request) -> web.StreamResponse:
    """Delegate incoming HTTP request to the ReverseProxyHandler."""
    handler = request.app[PROXY_HANDLER_KEY]
    return await handler.handle_proxy(request)


def _authorize_admin(request: web.Request) -> web.Response | None:
    """Enforce SENTINELX_LB_ADMIN_TOKEN if configured on the LB daemon."""
    expected = request.app[SETTINGS_KEY].admin_token
    if not expected:
        return None
    auth_header = request.headers.get("Authorization", "")
    token = ""
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
    elif "X-SentinelX-LB-Token" in request.headers:
        token = request.headers["X-SentinelX-LB-Token"].strip()
    if not token or not secrets.compare_digest(token, expected):
        return web.json_response({"error": "Unauthorized LB admin request"}, status=401)
    return None


async def live_traffic(request: web.Request) -> web.StreamResponse:
    denied = _authorize_admin(request)
    if denied is not None:
        return denied
    owner = request.app[OWNER_KEY].owner_project_id
    if not owner or request.query.get("project_id") != owner:
        return web.json_response({"error": "Inactive project"}, status=409)
    return await request.app[TRAFFIC_KEY].stream(request)


async def update_lb_config(request: web.Request) -> web.Response:
    """Validate all fields and ownership before atomically publishing a new configuration."""
    denied = _authorize_admin(request)
    if denied is not None:
        return denied
    try:
        payload = ConfigUpdate.model_validate(await request.json())
    except (ValidationError, ValueError, TypeError):
        return web.json_response({"error": "Invalid LB configuration"}, status=422)
    if payload.release_owner and (payload.backends != [] or payload.owner_project_id is None):
        return web.json_response(
            {"error": "Releasing ownership requires owner and empty pool"}, status=422
        )
    async with request.app[CONFIG_LOCK_KEY]:
        owner = request.app[OWNER_KEY].owner_project_id
        if owner is not None and owner != payload.owner_project_id:
            return web.json_response({"error": "LB is owned by another project"}, status=409)
        settings = request.app[SETTINGS_KEY]
        # Stopping/updating the checker can await; no routing state is changed until it completes.
        if payload.health_check is not None:
            await request.app[HEALTH_CHECKER_KEY].update_config(payload.health_check)
        if payload.algorithm is not None:
            request.app[BALANCER_KEY].set_algorithm(payload.algorithm)
            settings.algorithm = payload.algorithm
        if payload.backends is not None:
            request.app[POOL_KEY].sync_pool(
                payload.backends, check_new=request.app[HEALTH_CHECKER_KEY].config.enabled
            )
            settings.backends = payload.backends
        if payload.health_check is not None:
            settings.health_check = payload.health_check
        if payload.release_owner:
            request.app[TRAFFIC_KEY].reset()
            request.app[OWNER_KEY].owner_project_id = None
        elif payload.owner_project_id is not None:
            request.app[OWNER_KEY].owner_project_id = payload.owner_project_id
    request.app[HEALTH_CHECKER_KEY].trigger_probe_now()
    return await lb_status(request)


async def update_lb_algorithm(request: web.Request) -> web.Response:
    """Hot-switch LB routing algorithm."""
    denied = _authorize_admin(request)
    if denied is not None:
        return denied

    try:
        payload: dict[str, Any] = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body"}, status=400)

    async with request.app[CONFIG_LOCK_KEY]:
        raw_algo = payload.get("algorithm")
        if request.app[OWNER_KEY].owner_project_id is not None:
            return web.json_response(
                {"error": "Use the owning Controller to change configuration"}, status=409
            )
        try:
            algo = LBAlgorithm(str(raw_algo))
        except ValueError:
            return web.json_response({"error": f"Unsupported algorithm: {raw_algo}"}, status=422)

        balancer = request.app[BALANCER_KEY]
        settings = request.app[SETTINGS_KEY]
        balancer.set_algorithm(algo)
        settings.algorithm = algo
        return await lb_status(request)


async def set_backend_state(request: web.Request) -> web.Response:
    """Enable or manually drain/disable a backend in the LB pool."""
    denied = _authorize_admin(request)
    if denied is not None:
        return denied

    try:
        payload: dict[str, Any] = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body"}, status=400)

    async with request.app[CONFIG_LOCK_KEY]:
        identifier = str(
            payload.get("identifier") or request.match_info.get("identifier") or ""
        ).strip()
        if request.app[OWNER_KEY].owner_project_id is not None:
            return web.json_response(
                {"error": "Use the owning Controller to change backend state"}, status=409
            )
        if not identifier:
            return web.json_response({"error": "Backend identifier is required"}, status=422)
        enabled = payload.get("enabled")
        if not isinstance(enabled, bool):
            return web.json_response({"error": "enabled boolean is required"}, status=422)
        force = bool(payload.get("force", False))

        pool = request.app[POOL_KEY]
        try:
            backend = pool.set_backend_admin_state(identifier, enabled, force=force)
        except KeyError as exc:
            return web.json_response({"error": str(exc)}, status=404)
        except ValueError as exc:
            return web.json_response({"error": str(exc)}, status=409)

        return web.json_response({"backend": backend.to_dict(), "pool": pool.stats()})


def create_app(settings: LBSettings | None = None) -> web.Application:
    """Build and configure the aiohttp Load Balancer web application."""
    if settings is None:
        settings = LBSettings()

    app = web.Application()
    app[CONFIG_LOCK_KEY] = asyncio.Lock()
    app[OWNER_KEY] = ControlState()
    app[TRAFFIC_KEY] = TrafficFeed()

    pool = BackendPool.from_configs(settings.backends)
    balancer = LoadBalancer(pool=pool, algorithm=settings.algorithm)
    health_checker = ActiveHealthChecker(pool=pool, config=settings.health_check)

    app[SETTINGS_KEY] = settings
    app[POOL_KEY] = pool
    app[BALANCER_KEY] = balancer
    app[HEALTH_CHECKER_KEY] = health_checker

    async def on_startup(application: web.Application) -> None:
        session = ClientSession(
            cookie_jar=DummyCookieJar(),
            auto_decompress=False,
        )
        handler = ReverseProxyHandler(
            balancer=balancer,
            session=session,
            client_timeout_seconds=settings.client_timeout_seconds,
            ingress_token=settings.ingress_token,
            traffic=app[TRAFFIC_KEY],
        )
        application[CLIENT_SESSION_KEY] = session
        application[PROXY_HANDLER_KEY] = handler

        await health_checker.start()

        logger.info(
            "SentinelX LB initialized with %d backends (algorithm=%s, health_check=%s)",
            len(settings.backends),
            balancer.algorithm.value,
            settings.health_check.enabled,
        )

    async def on_cleanup(application: web.Application) -> None:
        await health_checker.stop()

        session: ClientSession | None = application.get(CLIENT_SESSION_KEY)
        if session and not session.closed:
            await session.close()
            logger.info("Closed upstream ClientSession.")

    async def on_shutdown(application: web.Application) -> None:
        application[TRAFFIC_KEY].reset()

    app.on_shutdown.append(on_shutdown)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)

    # 1. Management and introspection endpoints
    app.router.add_get("/health", health_check)
    app.router.add_get("/lb/status", lb_status)
    app.router.add_get("/lb/admin/traffic", live_traffic, allow_head=False)
    app.router.add_put("/lb/admin/config", update_lb_config)
    app.router.add_patch("/lb/admin/algorithm", update_lb_algorithm)
    app.router.add_post("/lb/admin/backends/state", set_backend_state)

    # 2. Catch-all reverse proxy route (must be added last)
    app.router.add_route("*", "/{tail:.*}", proxy_dispatcher)

    return app
