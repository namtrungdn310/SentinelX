"""Read-only TCP/HTTP and operational-readiness checks from each Level 2 machine."""

from __future__ import annotations

import argparse
import json
import socket
import sys
from datetime import UTC, datetime
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import urlopen

from sentinelx_common.utils.urls import canonical_endpoint


def probe(base: str, path: str) -> dict[str, Any] | list[Any]:
    parsed = urlsplit(base)
    with socket.create_connection(
        (str(parsed.hostname), parsed.port or (443 if parsed.scheme == "https" else 80)), timeout=3
    ):
        pass
    with urlopen(base + path, timeout=5) as response:
        data = json.loads(response.read(2_000_000))
    if not isinstance(data, (dict, list)):
        raise ValueError("Expected a JSON object or array")
    return data


def run(args: argparse.Namespace) -> dict[str, Any]:
    checks: list[dict[str, Any]] = []

    def record(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "pass": ok, "detail": detail})

    controller = canonical_endpoint(args.controller)
    nodes: list[Any] = []
    try:
        health = probe(controller, "/api/v1/system/health")
        record(
            "controller TCP + health",
            isinstance(health, dict) and health.get("status") == "ok",
            "HTTP reachable",
        )
        ready = probe(controller, "/api/v1/system/ready")
        record(
            "controller database",
            isinstance(ready, dict) and ready.get("database") == "connected",
            "Readiness must confirm database connectivity",
        )
        raw = probe(controller, "/api/v1/nodes")
        nodes = [item for item in raw if isinstance(item, dict)] if isinstance(raw, list) else []
        if args.project:
            nodes = [node for node in nodes if node.get("project_id") == args.project]
        online = [node for node in nodes if node.get("status") == "online"]
        record(
            "online nodes",
            len(online) >= args.expect_nodes,
            f"{len(online)}/{args.expect_nodes} required",
        )
        for node in online:
            name = str(node.get("hostname", "node"))
            capabilities = node.get("agent_capabilities") or {}
            runtime = capabilities.get("runtime_status") or {}
            record(
                name + " resource",
                runtime.get("resource") == "ready",
                str(runtime.get("resource", "unknown")),
            )
            if args.require_capture:
                record(
                    name + " capture",
                    runtime.get("network") == "ready",
                    str(runtime.get("network", "unknown")),
                )
            if args.require_firewall:
                record(
                    name + " firewall",
                    runtime.get("executor") == "ready"
                    and capabilities.get("executor_mode") == "nftables",
                    str(runtime.get("executor", "unknown")),
                )
            try:
                stamp = datetime.fromisoformat(str(node.get("last_seen")).replace("Z", "+00:00"))
                age = (datetime.now(UTC) - stamp).total_seconds()
                record(
                    name + " heartbeat age",
                    -30 <= age <= 30,
                    f"{age:.1f}s; verify NTP if future/stale",
                )
            except (ValueError, TypeError):
                record(name + " heartbeat age", False, "Missing or invalid timestamp")
    except (HTTPError, URLError, OSError, ValueError) as error:
        record("controller", False, type(error).__name__)
    targets = [("backend", value, "/health") for value in args.backend]
    if args.lb:
        targets.append(("LB", args.lb, "/lb/status"))
    for index, (kind, value, path) in enumerate(targets):
        name = f"{kind} {index + 1}"
        try:
            response = probe(canonical_endpoint(value), path)
            record(name + " TCP + HTTP", isinstance(response, dict), "HTTP reachable")
            if kind == "LB" and isinstance(response, dict):
                pool = response.get("pool") or {}
                record(
                    name + " routable pool",
                    pool.get("routable_backends", 0) > 0,
                    f"{pool.get('routable_backends', 0)} routable",
                )
                if args.project:
                    record(
                        name + " owner",
                        response.get("owner_project_id") == args.project,
                        "Runtime must belong to selected project",
                    )
        except (HTTPError, URLError, OSError, ValueError) as error:
            record(name, False, type(error).__name__)
    return {
        "checked_at": datetime.now(UTC).isoformat(),
        "pass": all(check["pass"] for check in checks),
        "checks": checks,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--controller", required=True)
    parser.add_argument("--lb")
    parser.add_argument("--backend", action="append", default=[])
    parser.add_argument("--project")
    parser.add_argument("--expect-nodes", type=int, default=2)
    parser.add_argument("--require-capture", action="store_true")
    parser.add_argument("--require-firewall", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.expect_nodes <= 100:
        parser.error("--expect-nodes must be 1..100")
    try:
        report = run(args)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(report, indent=2, ensure_ascii=False))
    sys.exit(0 if report["pass"] else 1)


if __name__ == "__main__":
    main()
