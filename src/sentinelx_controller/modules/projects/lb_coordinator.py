"""Coordinator bridging per-project PostgreSQL LB config and sentinelx_lb HTTP API."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncGenerator, AsyncIterator
from typing import TYPE_CHECKING, Any

import aiohttp
from fastapi import HTTPException

from sentinelx_common.contracts.projects import (
    LBAlgorithmType,
    LBBackendRuntimeResponse,
    LBBackendStateUpdateRequest,
    ProjectLBConfigContract,
    ProjectLBStatusResponse,
)

if TYPE_CHECKING:
    from sentinelx_common.contracts.nodes import NodeResponse
    from sentinelx_controller.modules.nodes.service import NodeService
    from sentinelx_controller.modules.projects.service import ProjectService

logger = logging.getLogger("sentinelx_controller.projects.lb")


def _backend_url(node: NodeResponse) -> str:
    ip = node.lb_backend_ip or node.ip_address
    if not ip:
        raise ValueError("Missing LB destination")
    host = f"[{ip}]" if ":" in ip and not ip.startswith("[") else ip
    return f"http://{host}:{node.lb_backend_port}"


class ProjectLBCoordinator:
    """Synchronizes Project LB pool/algorithm state with the target sentinelx_lb instance."""

    def __init__(
        self,
        project_service: ProjectService,
        node_service: NodeService,
        lb_admin_token: str | None = None,
        default_lb_url: str | None = None,
        timeout_seconds: float = 2.5,
    ) -> None:
        self._projects = project_service
        self._nodes = node_service
        self._admin_token = lb_admin_token
        self._default_lb_url = (
            default_lb_url.strip().rstrip("/")
            if default_lb_url and default_lb_url.strip()
            else None
        )
        self._timeout = aiohttp.ClientTimeout(total=timeout_seconds)

    def _resolve_lb_url(self, lb_cfg: ProjectLBConfigContract) -> str | None:
        raw = (lb_cfg.lb_url or self._default_lb_url or "").strip().rstrip("/")
        return raw or None

    def _headers(self) -> dict[str, str]:
        if self._admin_token:
            return {"Authorization": f"Bearer {self._admin_token}"}
        return {}

    async def _build_desired_payload(
        self,
        project_id: str,
        lb_cfg: ProjectLBConfigContract,
    ) -> tuple[list[dict[str, Any]], dict[str, str], list[LBBackendRuntimeResponse]]:
        nodes = await self._nodes.list_nodes(project_id_str=project_id)
        backend_nodes = [n for n in nodes if n.lb_role == "lb_backend"]
        backends_payload: list[dict[str, Any]] = []
        url_to_node_id: dict[str, str] = {}
        fallback_items: list[LBBackendRuntimeResponse] = []
        for node in backend_nodes:
            url = _backend_url(node)
            url_to_node_id[url] = node.node_id
            health_path = node.lb_health_path or lb_cfg.health_path
            backends_payload.append(
                {
                    "url": url,
                    "name": node.hostname,
                    "weight": 1,
                    "health_path": health_path,
                    "admin_enabled": node.lb_admin_enabled,
                }
            )
            fallback_items.append(
                LBBackendRuntimeResponse(
                    name=node.hostname,
                    url=url,
                    node_id=node.node_id,
                    weight=1,
                    health_path=health_path,
                    is_healthy=False,
                    admin_enabled=node.lb_admin_enabled,
                    health_state="unknown",
                )
            )
        return backends_payload, url_to_node_id, fallback_items

    @staticmethod
    def _config_body(
        lb_cfg: ProjectLBConfigContract,
        backends_payload: list[dict[str, Any]],
        project_id: str,
    ) -> dict[str, Any]:
        return {
            "owner_project_id": project_id,
            "algorithm": lb_cfg.algorithm,
            "backends": backends_payload,
            "health_check": {
                "enabled": True,
                "path": lb_cfg.health_path,
                "interval_seconds": lb_cfg.health_interval_seconds,
                "failure_threshold": lb_cfg.failure_threshold,
                "success_threshold": lb_cfg.success_threshold,
            },
        }

    def _map_status_response(
        self,
        project_id: str,
        lb_cfg: ProjectLBConfigContract,
        raw: dict[str, Any],
        url_to_node_id: dict[str, str],
        *,
        sync_status: str = "synced",
        sync_message: str | None = None,
    ) -> ProjectLBStatusResponse:
        raw_pool = raw.get("pool")
        pool: dict[str, Any] = raw_pool if isinstance(raw_pool, dict) else {}
        raw_backends_obj = pool.get("backends")
        raw_backends: list[Any] = raw_backends_obj if isinstance(raw_backends_obj, list) else []
        backends: list[LBBackendRuntimeResponse] = []
        for item in raw_backends:
            if not isinstance(item, dict):
                continue
            url = str(item.get("url") or "").rstrip("/")
            backends.append(
                LBBackendRuntimeResponse(
                    name=str(item.get("name") or url),
                    url=url,
                    node_id=url_to_node_id.get(url),
                    weight=int(item.get("weight") or 1),
                    health_path=(
                        str(item["health_path"]) if item.get("health_path") is not None else None
                    ),
                    is_healthy=bool(item.get("is_healthy", True)),
                    admin_enabled=bool(item.get("admin_enabled", True)),
                    health_state=str(item.get("health_state") or "healthy"),
                    in_flight=int(item.get("in_flight") or 0),
                    total_requests=int(item.get("total_requests") or 0),
                    success_requests=int(item.get("success_requests") or 0),
                    error_requests=int(item.get("error_requests") or 0),
                    consecutive_successes=int(item.get("consecutive_successes") or 0),
                    consecutive_failures=int(item.get("consecutive_failures") or 0),
                    last_health_check_at=(
                        str(item["last_health_check_at"])
                        if item.get("last_health_check_at") is not None
                        else None
                    ),
                    last_health_status_code=(
                        int(item["last_health_status_code"])
                        if isinstance(item.get("last_health_status_code"), int)
                        else None
                    ),
                    last_health_error=(
                        str(item["last_health_error"])
                        if item.get("last_health_error") is not None
                        else None
                    ),
                    flapping_detected=bool(item.get("flapping_detected", False)),
                )
            )
        raw_algo = str(raw.get("algorithm") or lb_cfg.algorithm)
        algo: LBAlgorithmType = (
            "least_in_flight" if raw_algo == "least_in_flight" else "round_robin"
        )
        raw_hc = raw.get("health_check")
        hc: dict[str, Any] = raw_hc if isinstance(raw_hc, dict) else {}
        return ProjectLBStatusResponse(
            project_id=project_id,
            enabled=lb_cfg.enabled,
            lb_url=self._resolve_lb_url(lb_cfg),
            algorithm=algo,
            reachable=True,
            sync_status=("synced" if sync_status == "synced" else "error"),
            sync_message=sync_message,
            health_check=dict(hc),
            total_backends=int(pool.get("total_backends") or len(backends)),
            healthy_backends=int(pool.get("healthy_backends") or 0),
            routable_backends=int(pool.get("routable_backends", pool.get("healthy_backends", 0))),
            admin_disabled_backends=int(pool.get("admin_disabled_backends") or 0),
            total_in_flight=int(pool.get("total_in_flight") or 0),
            total_requests=int(pool.get("total_requests") or 0),
            total_success=int(pool.get("total_success") or 0),
            total_errors=int(pool.get("total_errors") or 0),
            backends=backends,
        )

    async def _runtime(self, url: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        async with aiohttp.ClientSession(timeout=self._timeout) as session:
            async with session.request(
                "PUT" if body is not None else "GET",
                url + ("/lb/admin/config" if body is not None else "/lb/status"),
                json=body,
                headers=self._headers(),
            ) as response:
                if response.status >= 400:
                    raise HTTPException(response.status, (await response.text())[:200])
                raw = await response.json()
                if not isinstance(raw, dict):
                    raise ValueError("Invalid LB status")
                return raw

    @staticmethod
    def _matches(raw: dict[str, Any], desired: dict[str, Any]) -> bool:
        pool = raw.get("pool", {})
        actual = pool.get("backends", []) if isinstance(pool, dict) else []
        fields = ("url", "name", "weight", "health_path", "admin_enabled")

        def normalized(items: list[dict[str, Any]]) -> list[tuple[str, ...]]:
            return sorted(tuple(str(item.get(key)) for key in fields) for item in items)

        health = raw.get("health_check", {})
        return (
            raw.get("owner_project_id") == desired["owner_project_id"]
            and raw.get("algorithm") == desired["algorithm"]
            and normalized(actual) == normalized(desired["backends"])
            and all(health.get(key) == value for key, value in desired["health_check"].items())
        )

    async def _status(self, project_id: str, *, synchronize: bool) -> ProjectLBStatusResponse:
        project = (
            await self._projects.lock_lb(project_id)
            if synchronize
            else await self._projects.get_project(project_id)
        )
        config = project.load_balancer
        # A previously disabled LB retains its endpoint claim until cleanup succeeds.
        url = project.lb_endpoint
        if synchronize and config.enabled and url is None:
            await self._projects.update_lb_config(project_id, config)
            await self._projects.commit_changes()
            project = await self._projects.lock_lb(project_id)
            url = project.lb_endpoint
        payload, node_ids, fallback = await self._build_desired_payload(project_id, config)
        if not config.enabled and url is None:
            return ProjectLBStatusResponse(
                project_id=project_id, enabled=False, sync_status="disabled"
            )
        if url is None:
            return ProjectLBStatusResponse(
                project_id=project_id,
                enabled=config.enabled,
                sync_status="error",
                sync_message="Configure an exclusive LB endpoint before synchronization.",
                total_backends=len(fallback),
                backends=fallback,
            )
        desired = self._config_body(config, payload, project_id)
        try:
            raw = await self._runtime(url)
            owner = raw.get("owner_project_id")
            if owner is not None and owner != project_id:
                raise HTTPException(409, "LB runtime is owned by another project")
            if synchronize:
                if config.enabled:
                    if not self._matches(raw, desired):
                        raw = await self._runtime(url, desired)
                else:
                    await self._runtime(
                        url,
                        {
                            "owner_project_id": project_id,
                            "release_owner": True,
                            "backends": [],
                            "health_check": {"enabled": False},
                        },
                    )
                    await self._projects.release_endpoint(project_id)
                    await self._projects.commit_changes()
                    return ProjectLBStatusResponse(
                        project_id=project_id,
                        enabled=False,
                        lb_url=url,
                        sync_status="disabled",
                    )
            matched = config.enabled and self._matches(raw, desired)
            result = self._map_status_response(
                project_id,
                config,
                raw,
                node_ids,
                sync_status="synced" if matched else "error",
                sync_message=None
                if matched
                else "Desired configuration is pending reconciliation.",
            )
            return result.model_copy(
                update={"lb_url": url, "sync_status": "synced" if matched else "pending"}
            )
        except (aiohttp.ClientError, TimeoutError, OSError, ValueError, HTTPException) as error:
            conflict = isinstance(error, HTTPException)
            return ProjectLBStatusResponse(
                project_id=project_id,
                enabled=config.enabled,
                lb_url=url,
                algorithm=config.algorithm,
                reachable=conflict,
                sync_status="error" if conflict else "unreachable",
                sync_message=str(error.detail)
                if isinstance(error, HTTPException)
                else f"LB unavailable ({type(error).__name__})",
                total_backends=len(fallback),
                backends=fallback,
            )

    async def traffic_stream(self, project_id: str) -> AsyncIterator[str]:
        """Resolve ownership and destinations before the DB dependency closes."""
        project = await self._projects.get_project(project_id)
        if not project.load_balancer.enabled or not project.lb_endpoint:
            raise HTTPException(409, "Load Balancer is not active")
        _, nodes, _ = await self._build_desired_payload(project_id, project.load_balancer)
        return _relay_traffic(project.lb_endpoint, project_id, self._headers(), nodes)

    async def get_status(self, project_id: str) -> ProjectLBStatusResponse:
        """Read runtime/desired state without changing the LB."""
        return await self._status(project_id, synchronize=False)

    async def sync_project_lb(self, project_id: str) -> ProjectLBStatusResponse:
        """Commit desired changes before any remote side effect, then reconcile latest state."""
        await self._projects.commit_changes()
        return await self._status(project_id, synchronize=True)

    async def switch_algorithm(
        self, project_id: str, algorithm: LBAlgorithmType
    ) -> ProjectLBStatusResponse:
        await self._projects.update_lb_algorithm(project_id, algorithm)
        return await self.sync_project_lb(project_id)

    async def set_backend_state(
        self,
        project_id: str,
        node_id: str,
        request: LBBackendStateUpdateRequest,
    ) -> ProjectLBStatusResponse:
        project = await self._projects.lock_lb(project_id)
        if not project.load_balancer.enabled or not project.lb_endpoint:
            raise HTTPException(409, "Load Balancer is not enabled or configured")
        node = await self._nodes.get_node(node_id)
        if node.project_id != project_id or node.lb_role != "lb_backend":
            raise HTTPException(404, "Node is not an LB backend of this project")
        if not request.enabled and not request.force and node.lb_admin_enabled:
            status = await self.get_status(project_id)
            if not status.reachable or status.sync_status != "synced":
                raise HTTPException(
                    409, "Synchronize a reachable LB before draining, or explicitly force"
                )
            target = next((item for item in status.backends if item.node_id == node_id), None)
            if target is None:
                raise HTTPException(409, "Backend missing from the active LB pool")
            if target.is_healthy and target.admin_enabled and status.routable_backends <= 1:
                raise HTTPException(409, "Cannot drain the last healthy backend without force")
        await self._nodes.set_lb_admin_enabled(node_id, request.enabled)
        if node.lb_admin_enabled != request.enabled:
            action = "cho phép nhận tải trở lại" if request.enabled else "tạm rút máy chủ"
            self._projects.log_change(project_id, f"Đã lưu cấu hình LB · {action}", node_id)
        return await self.sync_project_lb(project_id)


async def _relay_traffic(
    endpoint: str, project_id: str, headers: dict[str, str], nodes: dict[str, str]
) -> AsyncGenerator[str, None]:
    """Relay only project-local node IDs and counts. No credentials or request data."""
    timeout = aiohttp.ClientTimeout(total=None, connect=3, sock_read=12)
    try:
        async with (
            aiohttp.ClientSession(timeout=timeout) as client,
            client.get(
                endpoint + "/lb/admin/traffic",
                params={"project_id": project_id},
                headers=headers,
                allow_redirects=False,
            ) as response,
        ):
            if response.status != 200 or response.content_type != "application/x-ndjson":
                return
            async for line in response.content:
                routes = [
                    (nodes[url], count)
                    for url, count in json.loads(line)
                    if url in nodes and type(count) is int and count > 0
                ]
                yield f"data: {json.dumps(routes)}\n\n"
    except (aiohttp.ClientError, TimeoutError, OSError, ValueError, TypeError):
        logger.info("LB traffic stream interrupted for project %s", project_id)
