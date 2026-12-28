"""Asynchronous HTTP client for Agent to Controller communication."""

import logging
from typing import Any

import aiohttp

from sentinelx_common.contracts.agents import (
    AgentEnrollRequest,
    AgentEnrollResponse,
    HeartbeatRequest,
    HeartbeatResponse,
)
from sentinelx_common.contracts.defense import CommandAckRequest, CommandAckResponse
from sentinelx_common.contracts.network import NetworkBatchRequest, NetworkBatchResponse
from sentinelx_common.contracts.telemetry import (
    MetricBatchRequest,
    MetricBatchResponse,
)

logger = logging.getLogger("sentinelx_agent.client")


class ControllerClientError(Exception):
    """Exception raised when Controller returns an error response."""

    def __init__(self, status_code: int, message: str) -> None:
        self.status_code = status_code
        self.message = message
        super().__init__(f"Controller request failed [HTTP {status_code}]: {message}")


class ControllerClient:
    """Async HTTP client communicating with SentinelX Controller."""

    def __init__(
        self,
        controller_url: str,
        timeout_seconds: float = 5.0,
        session: aiohttp.ClientSession | None = None,
    ) -> None:
        self._base_url = controller_url.rstrip("/")
        self._timeout = aiohttp.ClientTimeout(total=timeout_seconds)
        self._session = session
        self._owns_session = session is None

    async def _get_session(self) -> aiohttp.ClientSession:
        if self._session is None or (
            isinstance(self._session, aiohttp.ClientSession) and self._session.closed
        ):
            # Uvicorn closes idle connections at 5s, the same cadence as normal
            # telemetry. Retire sockets early so POSTs do not race that close.
            self._session = aiohttp.ClientSession(
                timeout=self._timeout,
                connector=aiohttp.TCPConnector(keepalive_timeout=3.0),
            )
            self._owns_session = True
        return self._session

    async def close(self) -> None:
        """Close active HTTP session."""
        if (
            self._owns_session
            and isinstance(self._session, aiohttp.ClientSession)
            and not self._session.closed
        ):
            await self._session.close()


    async def __aenter__(self) -> "ControllerClient":
        await self._get_session()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc_val: BaseException | None,
        exc_tb: Any,
    ) -> None:
        await self.close()

    async def _parse_payload(self, resp: aiohttp.ClientResponse) -> tuple[Any, str]:
        try:
            data = await resp.json()
            if isinstance(data, dict):
                detail = str(data.get("detail", data))
            else:
                detail = str(data)
            return data, detail
        except (aiohttp.ContentTypeError, ValueError):
            raw_text = ""
            if hasattr(resp, "text"):
                try:
                    raw_text = (await resp.text()).strip()
                except Exception:
                    raw_text = ""
            return None, raw_text[:200] or f"HTTP {resp.status}"

    async def enroll(self, request: AgentEnrollRequest) -> AgentEnrollResponse:
        """Send enrollment request to Controller."""
        url = f"{self._base_url}/api/v1/nodes/enroll"
        session = await self._get_session()

        payload = request.model_dump(mode="json")
        logger.info("Enrolling node with Controller at: %s", url)

        async with session.post(url, json=payload) as resp:
            data, detail = await self._parse_payload(resp)
            if resp.status != 200 or data is None:
                raise ControllerClientError(status_code=resp.status, message=detail)

            return AgentEnrollResponse.model_validate(data)

    async def send_heartbeat(self, request: HeartbeatRequest) -> HeartbeatResponse:
        """Send heartbeat message to Controller."""
        url = f"{self._base_url}/api/v1/nodes/heartbeat"
        session = await self._get_session()

        payload = request.model_dump(mode="json")
        logger.debug("Sending heartbeat to %s (sequence=%d)", url, request.sequence)

        async with session.post(url, json=payload) as resp:
            data, detail = await self._parse_payload(resp)
            if resp.status != 200 or data is None:
                raise ControllerClientError(status_code=resp.status, message=detail)

            return HeartbeatResponse.model_validate(data)

    async def send_metrics(self, request: MetricBatchRequest) -> MetricBatchResponse:
        """Send a batch of metric samples to Controller."""
        url = f"{self._base_url}/api/v1/telemetry/metrics"
        session = await self._get_session()

        payload = request.model_dump(mode="json")
        for sample in payload["samples"]:
            if sample["service_memory"] is None:
                del sample["service_memory"]
        logger.debug(
            "Sending metric batch to %s (sequence=%d, count=%d)",
            url,
            request.sequence,
            len(request.samples),
        )

        async with session.post(url, json=payload) as resp:
            data, detail = await self._parse_payload(resp)
            if resp.status != 200 or data is None:
                raise ControllerClientError(status_code=resp.status, message=detail)

            return MetricBatchResponse.model_validate(data)

    async def send_network(self, request: NetworkBatchRequest) -> NetworkBatchResponse:
        """Send only aggregate windows; body/credentials are never logged."""
        session = await self._get_session()
        async with session.post(
            f"{self._base_url}/api/v1/telemetry/network-features",
            json=request.model_dump(mode="json"),
        ) as response:
            data, detail = await self._parse_payload(response)
            if response.status != 200 or data is None:
                raise ControllerClientError(
                    response.status,
                    detail or "Network ingestion rejected",
                )
            return NetworkBatchResponse.model_validate(data)

    async def ack_defense_action(
        self,
        action_id: str,
        request: CommandAckRequest,
    ) -> CommandAckResponse:
        """Send command execution ACK to Controller."""
        url = f"{self._base_url}/api/v1/defense/actions/{action_id}/ack"
        session = await self._get_session()

        payload = request.model_dump(mode="json")
        logger.debug("Sending command ACK to %s: status=%s", url, request.status)

        async with session.post(url, json=payload) as resp:
            data, detail = await self._parse_payload(resp)
            if resp.status != 200 or data is None:
                raise ControllerClientError(status_code=resp.status, message=detail)

            return CommandAckResponse.model_validate(data)


