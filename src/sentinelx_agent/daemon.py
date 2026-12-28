"""Main daemon lifecycle orchestrator for SentinelX Agent."""

import asyncio
import logging
import socket
import time
from datetime import UTC, datetime

import aiohttp
import psutil

from sentinelx_agent.client import ControllerClient, ControllerClientError
from sentinelx_agent.collectors.base import MetricCollector
from sentinelx_agent.collectors.real import RealResourceCollector
from sentinelx_agent.config import AgentSettings
from sentinelx_agent.defense.processor import CommandProcessor
from sentinelx_agent.identity import AgentIdentity, AgentIdentityManager
from sentinelx_agent.telemetry import TelemetryBatcher
from sentinelx_common.contracts.agents import (
    AgentEnrollRequest,
    AgentRuntimeStatus,
    HeartbeatRequest,
    RunningCadence,
    interface_ip,
)
from sentinelx_common.contracts.telemetry import MetricBatchRequest

logger = logging.getLogger("sentinelx_agent.daemon")


def collect_addresses() -> list[str] | None:
    """Prefer Tailscale for display. The operator chooses the LB endpoint separately."""
    try:
        stats = psutil.net_if_stats()
        interfaces = psutil.net_if_addrs()
    except (OSError, psutil.Error):
        return None
    found: dict[str, tuple[bool, bool, str]] = {}
    for name, records in interfaces.items():
        if name in stats and not stats[name].isup:
            continue
        if name.startswith(("veth", "docker", "br-", "virbr")):
            continue
        for item in records:
            if item.family not in (socket.AF_INET, socket.AF_INET6):
                continue
            try:
                ip = interface_ip(item.address)
            except ValueError:
                continue
            found[ip] = (":" in ip, not name.startswith("tailscale"), ip)
    return sorted(found, key=found.__getitem__)[:32]


class AgentDaemon:
    """Agent daemon controlling identity bootstrap, heartbeat loop, and telemetry collection."""

    def __init__(
        self,
        settings: AgentSettings,
        client: ControllerClient | None = None,
        collector: MetricCollector | None = None,
        batcher: TelemetryBatcher | None = None,
        command_processor: CommandProcessor | None = None,
    ) -> None:
        self.settings = settings
        self._client = client or ControllerClient(
            controller_url=settings.controller_url,
            timeout_seconds=settings.timeout_seconds,
        )
        self._owns_client = client is None

        self._collector: MetricCollector = (
            collector
            if collector is not None
            else RealResourceCollector(disk_path=settings.telemetry_disk_path)
        )

        self._batcher = batcher if batcher is not None else TelemetryBatcher()
        self._command_processor = command_processor or CommandProcessor(settings=self.settings)
        self._identity: AgentIdentity | None = None
        self._stop_event = asyncio.Event()
        self._telemetry_sequence: int = 1
        self._runtime_telemetry_interval: float = float(settings.telemetry_interval_seconds)
        self._runtime_network_window_seconds: int = int(settings.network_window_seconds)
        self._runtime_network_step_seconds: int = int(settings.network_step_seconds)
        self._hardware_info = self._collect_hardware_info()
        self._runtime_status = AgentRuntimeStatus(
            network="starting" if settings.network_capture_enabled else "disabled",
        )

    def _network_status(self, state: str, error: str | None) -> None:
        self._runtime_status.network = "ready" if state == "ready" else "degraded"
        self._runtime_status.network_error = error

    def _get_network_timing(self) -> tuple[int, int]:
        """Return active (window_seconds, step_seconds) synced from Controller heartbeats."""
        return (self._runtime_network_window_seconds, self._runtime_network_step_seconds)

    def _collect_hardware_info(self) -> dict[str, int] | None:
        """Read static host CPU, RAM, and disk capacities cleanly."""
        info: dict[str, int] = {}
        try:
            cores = psutil.cpu_count(logical=True)
            if cores is not None and cores > 0:
                info["cpu_cores"] = int(cores)
        except Exception:
            pass
        try:
            mem_total = int(psutil.virtual_memory().total)
            if mem_total > 0:
                info["total_memory_bytes"] = mem_total
        except Exception:
            pass
        try:
            disk_path = self.settings.telemetry_disk_path or "/"
            disk_total = int(psutil.disk_usage(disk_path).total)
            if disk_total > 0:
                info["total_disk_bytes"] = disk_total
        except Exception:
            pass
        return info or None

    @property
    def identity(self) -> AgentIdentity | None:
        """Currently loaded or enrolled agent identity."""
        return self._identity

    @property
    def batcher(self) -> TelemetryBatcher:
        """Telemetry batcher buffer."""
        return self._batcher

    @property
    def collector(self) -> MetricCollector:
        """Metric collector."""
        return self._collector

    async def bootstrap_identity(self) -> AgentIdentity:
        """Load existing identity from disk or perform enrollment handshake."""
        # 1. Attempt to load existing credentials
        existing = AgentIdentityManager.load(self.settings.identity_path)
        if self.settings.identity_path.exists() and existing is None:
            raise ValueError("Identity file is invalid; restore it before starting the Agent")
        if existing is not None:
            if self.settings.node_id and existing.node_id != self.settings.node_id:
                raise ValueError("Configured node_id does not match the saved identity")
            self._identity = existing
            return existing

        # 2. Perform initial enrollment
        if not self.settings.node_id or not self.settings.enrollment_token:
            raise RuntimeError(
                "Cannot enroll Agent: node_id and enrollment_token must be configured "
                "when no identity file exists."
            )

        logger.info(
            "Performing initial Agent enrollment for node: %s",
            self.settings.node_id,
        )
        enroll_request = AgentEnrollRequest(
            node_id=self.settings.node_id,
            enrollment_token=self.settings.enrollment_token,
            agent_version=self.settings.agent_version,
            hostname=self.settings.hostname,
            os_info=self.settings.os_info,
            addresses=collect_addresses(),
            hardware_info=self._hardware_info,
        )

        resp = await self._client.enroll(enroll_request)
        identity = AgentIdentity(
            node_id=resp.node_id,
            agent_id=resp.agent_id,
            status=resp.status,
            enrolled_at=resp.enrolled_at,
        )

        AgentIdentityManager.save(self.settings.identity_path, identity)
        self._identity = identity
        logger.info("Agent enrolled successfully")
        return identity

    async def run(self, stop_event: asyncio.Event | None = None) -> None:
        """Run daemon lifecycle: bootstrap identity then maintain heartbeat and telemetry loops."""
        if stop_event is not None:
            self._stop_event = stop_event

        logger.info(
            "Starting SentinelX Agent daemon [Controller: %s, Hostname: %s]...",
            self.settings.controller_url,
            self.settings.hostname,
        )

        tasks: list[asyncio.Task[None]] = []
        try:
            retry_delay = self.settings.retry_initial_delay_seconds
            while not self._stop_event.is_set():
                try:
                    await self.bootstrap_identity()
                    break
                except (ControllerClientError, aiohttp.ClientError, TimeoutError, OSError) as err:
                    # A remote error body may echo the enrollment token or agent credential.
                    logger.warning(
                        "Identity bootstrap failed (%s). Retrying in %.1fs...",
                        type(err).__name__,
                        retry_delay,
                    )
                    try:
                        await asyncio.wait_for(self._stop_event.wait(), timeout=retry_delay)
                    except TimeoutError:
                        pass
                    retry_delay = min(
                        retry_delay * self.settings.retry_backoff_factor,
                        self.settings.retry_max_delay_seconds,
                    )
            if self._stop_event.is_set() or self._identity is None:
                return
            tasks = [
                asyncio.create_task(self._heartbeat_loop()),
                asyncio.create_task(self._telemetry_loop()),
            ]
            self._command_processor.set_identity(self._identity)
            tasks.append(
                asyncio.create_task(self._command_processor.run(self._client, self._stop_event))
            )
            if self.settings.network_capture_enabled:
                from sentinelx_agent.network.runtime import run_network

                tasks.append(
                    asyncio.create_task(
                        run_network(
                            self.settings,
                            self._identity,
                            self._client,
                            self._stop_event,
                            window_timing_getter=self._get_network_timing,
                            status_callback=self._network_status,
                        )
                    )
                )
            await asyncio.gather(*tasks)
        finally:
            self._stop_event.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await self.shutdown()

    async def _heartbeat_loop(self) -> None:
        """Periodic heartbeat loop with exponential backoff on failure."""
        assert self._identity is not None
        sequence = 1
        current_delay = self.settings.retry_initial_delay_seconds
        next_interval = float(self.settings.heartbeat_interval_seconds)

        logger.info("Agent heartbeat loop started (node_id=%s)", self._identity.node_id)

        while not self._stop_event.is_set():
            req = HeartbeatRequest(
                node_id=self._identity.node_id,
                agent_id=self._identity.agent_id,
                sequence=sequence,
                sent_at=datetime.now(UTC),
                command_protocol_version=2,
                executor_mode=self.settings.defense_executor_type,
                supported_actions=self._command_processor.supported_actions,
                addresses=await asyncio.to_thread(collect_addresses),
                hardware_info=self._hardware_info,
                running_cadence=RunningCadence(
                    telemetry=self._runtime_telemetry_interval,
                    window=self._runtime_network_window_seconds,
                    step=self._runtime_network_step_seconds,
                ),
                runtime_status=self._runtime_status.model_copy(
                    update={
                        "executor": self._command_processor.runtime_state,
                    }
                ),
            )

            try:
                resp = await self._client.send_heartbeat(req)
                sequence += 1
                current_delay = self.settings.retry_initial_delay_seconds
                next_interval = float(resp.next_interval_seconds)
                if resp.telemetry_interval_seconds is not None:
                    self._runtime_telemetry_interval = float(resp.telemetry_interval_seconds)
                if (
                    resp.network_window_seconds is not None
                    and resp.network_step_seconds is not None
                    and resp.network_window_seconds >= resp.network_step_seconds >= 1
                ):
                    self._runtime_network_window_seconds = int(resp.network_window_seconds)
                    self._runtime_network_step_seconds = int(resp.network_step_seconds)
                logger.debug(
                    "Heartbeat acknowledged (seq=%d, next_interval=%.1fs, commands=%d)",
                    sequence - 1,
                    next_interval,
                    len(resp.commands),
                )
                if resp.commands:
                    for cmd in resp.commands:
                        self._command_processor.enqueue(cmd)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=next_interval)
                except TimeoutError:
                    pass

            except (ControllerClientError, aiohttp.ClientError, TimeoutError) as err:
                logger.warning(
                    "Heartbeat failed [seq=%d]: %s. Retrying in %.1fs...",
                    sequence,
                    type(err).__name__,
                    current_delay,
                )
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=current_delay)
                except TimeoutError:
                    pass
                current_delay = min(
                    current_delay * self.settings.retry_backoff_factor,
                    self.settings.retry_max_delay_seconds,
                )

    async def _telemetry_loop(self) -> None:
        """Periodic metric collection and batch dispatching loop."""
        assert self._identity is not None
        current_delay = self.settings.retry_initial_delay_seconds
        interval = float(self.settings.telemetry_interval_seconds)

        logger.info(
            "Agent telemetry loop started (interval=%.1fs, batch_size=%d, collector=%s)",
            interval,
            self.settings.telemetry_batch_size,
            type(self._collector).__name__,
        )

        last_flush_monotonic = time.monotonic()

        while not self._stop_event.is_set():
            try:
                await asyncio.wait_for(
                    self._stop_event.wait(),
                    timeout=self._runtime_telemetry_interval,
                )
            except TimeoutError:
                pass

            if self._stop_event.is_set():
                break

            # Thu thập metric trong worker thread - không bao giờ chặn asyncio event loop
            try:
                sample = await asyncio.to_thread(self._collector.collect)
                self._runtime_status.resource = "ready"
                self._runtime_status.resource_observed_at = sample.observed_at
            except (OSError, psutil.Error) as err:
                self._runtime_status.resource = "degraded"
                logger.warning("Resource collection failed; retrying next interval: %s", err)
                continue
            self._batcher.add(sample)

            now_mono = time.monotonic()
            should_flush = self._batcher.is_ready(self.settings.telemetry_batch_size) or (
                len(self._batcher) > 0 and (now_mono - last_flush_monotonic) >= 15.0
            )
            # A one-sample stream must catch up after a failed send. Otherwise
            # every retry leaves the dashboard another interval behind forever.
            while should_flush and not self._stop_event.is_set():
                should_flush = False
                samples_to_send = self._batcher.drain(self.settings.telemetry_batch_size)
                batch_req = MetricBatchRequest(
                    node_id=self._identity.node_id,
                    agent_id=self._identity.agent_id,
                    sequence=self._telemetry_sequence,
                    sent_at=datetime.now(UTC),
                    samples=samples_to_send,
                )
                try:
                    resp = await self._client.send_metrics(batch_req)
                    self._telemetry_sequence += 1
                    should_flush = (
                        self.settings.telemetry_batch_size == 1 and len(self._batcher) > 0
                    )
                    last_flush_monotonic = time.monotonic()
                    current_delay = self.settings.retry_initial_delay_seconds
                    logger.debug(
                        "Telemetry batch acknowledged (seq=%d, processed=%d)",
                        self._telemetry_sequence - 1,
                        resp.processed_count,
                    )
                except ControllerClientError as err:
                    if 400 <= err.status_code < 500 and err.status_code != 429:
                        logger.error(
                            "Telemetry batch rejected permanently [seq=%d, HTTP %d]: %s. "
                            "Dropping rejected batch.",
                            self._telemetry_sequence,
                            err.status_code,
                            err.message,
                        )
                        continue
                    logger.warning(
                        "Telemetry batch dispatch failed [seq=%d, HTTP %d]: %s. Re-buffering...",
                        self._telemetry_sequence,
                        err.status_code,
                        type(err).__name__,
                    )
                    self._batcher.requeue(samples_to_send)
                    try:
                        await asyncio.wait_for(self._stop_event.wait(), timeout=current_delay)
                    except TimeoutError:
                        pass
                    current_delay = min(
                        current_delay * self.settings.retry_backoff_factor,
                        self.settings.retry_max_delay_seconds,
                    )
                except (aiohttp.ClientError, TimeoutError) as err:
                    logger.warning(
                        "Telemetry batch dispatch failed [seq=%d]: %s. Re-buffering...",
                        self._telemetry_sequence,
                        type(err).__name__,
                    )
                    self._batcher.requeue(samples_to_send)
                    try:
                        await asyncio.wait_for(self._stop_event.wait(), timeout=current_delay)
                    except TimeoutError:
                        pass
                    current_delay = min(
                        current_delay * self.settings.retry_backoff_factor,
                        self.settings.retry_max_delay_seconds,
                    )

    async def shutdown(self) -> None:
        """Cleanly stop daemon and release client resources."""
        self._stop_event.set()
        if self._owns_client:
            await self._client.close()
        logger.info("SentinelX Agent daemon shut down cleanly.")
