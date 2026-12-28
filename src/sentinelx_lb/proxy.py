"""HTTP Reverse Proxy engine for SentinelX Load Balancer."""

import ipaddress
import logging
import secrets
from collections.abc import Mapping
from typing import Any

from aiohttp import ClientError, ClientSession, ClientTimeout, web
from multidict import CIMultiDict

from sentinelx_lb.balancer import LoadBalancer
from sentinelx_lb.traffic import TrafficFeed

logger = logging.getLogger("sentinelx_lb.proxy")

# RFC 7230 §6.1 / RFC 2616 §13.5.1: Hop-by-hop headers that must not be forwarded by a proxy
HOP_BY_HOP_HEADERS: frozenset[str] = frozenset({
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
})


def filter_forward_headers(
    request: web.Request, ingress_token: str | None = None,
) -> CIMultiDict[str]:
    """Rebuild forwarding metadata at the trust boundary, preserving repeated headers."""
    headers: CIMultiDict[str] = CIMultiDict()
    excluded = HOP_BY_HOP_HEADERS.union(
        part.strip().lower()
        for value in request.headers.getall("Connection", [])
        for part in value.split(",")
    )
    for key, value in request.headers.items():
        name = key.lower()
        if name in excluded or name in {"forwarded", "x-real-ip", "x-sentinelx-ingress"}:
            continue
        if not name.startswith("x-forwarded-"):
            headers.add(key, value)

    client_ip = request.remote or "unknown"
    supplied = request.headers.getall("X-SentinelX-Ingress", [])
    if ingress_token and len(supplied) == 1 and secrets.compare_digest(
        supplied[0].encode(), ingress_token.encode()
    ):
        forwarded = request.headers.getall("X-Forwarded-For", [])
        if len(forwarded) != 1:
            raise web.HTTPBadRequest(text="Expected one ingress address")
        try:
            client_ip = str(ipaddress.ip_address(forwarded[0]))
        except ValueError as exc:
            raise web.HTTPBadRequest(text="Invalid ingress address") from exc

    headers["X-Forwarded-For"] = client_ip
    headers["X-Real-IP"] = client_ip
    headers["X-Forwarded-Proto"] = request.scheme
    headers["X-Forwarded-Host"] = request.host

    return headers


def filter_response_headers(upstream_headers: Mapping[str, str]) -> CIMultiDict[str]:
    """Filter upstream response headers while preserving multi-value headers like Set-Cookie."""
    headers: CIMultiDict[str] = CIMultiDict()
    for key, val in upstream_headers.items():
        if key.lower() not in HOP_BY_HOP_HEADERS:
            headers.add(key, val)
    return headers


class ReverseProxyHandler:
    """Dispatches incoming client HTTP traffic to chosen upstream backend with streaming."""

    def __init__(
        self,
        balancer: LoadBalancer,
        session: ClientSession,
        client_timeout_seconds: float = 30.0,
        ingress_token: str | None = None,
        traffic: TrafficFeed | None = None,
    ) -> None:
        self.balancer = balancer
        self.session = session
        self.client_timeout_seconds = client_timeout_seconds
        self.ingress_token = ingress_token
        self.traffic = traffic

    async def handle_proxy(self, request: web.Request) -> web.StreamResponse:
        """Route client request to the selected upstream backend."""
        fwd_headers = filter_forward_headers(request, self.ingress_token)
        backend = self.balancer.select_backend()
        if backend is None:
            return web.json_response(
                {
                    "error": "Service Unavailable",
                    "message": "No healthy upstream backends available in pool",
                },
                status=503,
            )

        # 1. Acquire in-flight slot
        backend.acquire()
        if self.traffic is not None:
            self.traffic.record(backend.url)
        status_code: int = 502
        is_error: bool = False

        try:
            target_url = f"{backend.url}{request.rel_url}"
            is_chunked = "chunked" in request.headers.get("Transfer-Encoding", "").lower()
            body: Any = request.content if is_chunked else await request.read()
            timeout = ClientTimeout(total=self.client_timeout_seconds)

            async with self.session.request(
                method=request.method,
                url=target_url,
                headers=fwd_headers,
                data=body,
                timeout=timeout,
                allow_redirects=False,
            ) as upstream_resp:
                status_code = upstream_resp.status
                resp_headers = filter_response_headers(upstream_resp.headers)

                # Initialize stream back to client
                client_resp = web.StreamResponse(status=status_code, headers=resp_headers)
                await client_resp.prepare(request)

                # Stream response payload in 64KB chunks
                async for chunk in upstream_resp.content.iter_chunked(65536):
                    await client_resp.write(chunk)

                await client_resp.write_eof()
                return client_resp

        except TimeoutError:
            is_error = True
            status_code = 504
            logger.warning("Gateway timeout connecting to upstream backend: %s", backend.url)
            return web.json_response(
                {
                    "error": "Gateway Timeout",
                    "message": (
                        f"Upstream backend {backend.name} timed out "
                        f"after {self.client_timeout_seconds}s"
                    ),
                    "upstream": backend.url,
                },
                status=504,
            )

        except ClientError as exc:
            is_error = True
            status_code = 502
            logger.warning("Bad gateway error contacting upstream %s: %s", backend.url, exc)
            return web.json_response(
                {
                    "error": "Bad Gateway",
                    "message": f"Failed to connect to upstream backend {backend.name}",
                    "upstream": backend.url,
                    "detail": str(exc),
                },
                status=502,
            )

        except Exception as exc:
            is_error = True
            status_code = 502
            logger.error("Unexpected error proxying to upstream %s: %s", backend.url, exc)
            return web.json_response(
                {
                    "error": "Bad Gateway",
                    "message": "Internal error proxying request to upstream",
                    "upstream": backend.url,
                },
                status=502,
            )

        finally:
            # 2. Guarantee release in-flight slot
            backend.release(status_code=status_code, is_error=is_error)
