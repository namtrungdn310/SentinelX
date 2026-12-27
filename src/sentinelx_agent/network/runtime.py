"""Isolated capture supervisor and bounded delivery; resource monitoring stays alive."""

import asyncio
import logging
import time
from collections import deque
from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID

from sentinelx_agent.client import ControllerClient, ControllerClientError
from sentinelx_agent.config import AgentSettings
from sentinelx_agent.identity import AgentIdentity
from sentinelx_agent.network.aggregation import SlidingWindowAggregator
from sentinelx_agent.network.capture import PacketCapture
from sentinelx_common.contracts.network import NetworkBatchRequest, NetworkWindow

logger = logging.getLogger("sentinelx_agent.network")


async def wait_stop(stop: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop.wait(), timeout=seconds)
    except TimeoutError:
        pass


async def run_network(
    settings: AgentSettings,
    identity: AgentIdentity,
    client: ControllerClient,
    stop: asyncio.Event,
    *,
    window_timing_getter: Callable[[], tuple[int, int]] | None = None,
    status_callback: Callable[[str, str | None], None] | None = None,
) -> None:
    pending: deque[NetworkWindow] = deque(maxlen=16)
    sequence = 1
    retry = settings.retry_initial_delay_seconds
    while not stop.is_set():
        reconfigure_immediately = False
        window_seconds, step_seconds = (
            window_timing_getter()
            if window_timing_getter is not None
            else (settings.network_window_seconds, settings.network_step_seconds)
        )
        aggregator = SlidingWindowAggregator(
            settings.network_interface,
            window_seconds=window_seconds,
            step_seconds=step_seconds,
            max_groups=settings.network_max_groups,
            start_monotonic=time.monotonic(),
            start_utc=datetime.now(UTC),
        )
        capture = PacketCapture(settings.network_interface, settings.network_bpf_filter, aggregator)
        start = asyncio.create_task(asyncio.to_thread(capture.start))
        try:
            try:
                await asyncio.shield(start)
            except asyncio.CancelledError:
                await start
                raise
            logger.info(
                "Network capture active on interface=%s (window=%ds, step=%ds)",
                settings.network_interface,
                window_seconds,
                step_seconds,
            )
            retry = settings.retry_initial_delay_seconds
            if status_callback:
                status_callback("ready", None)
            while not stop.is_set():
                await wait_stop(stop, step_seconds)
                if stop.is_set():
                    break
                if not capture.running:
                    raise RuntimeError("Capture thread stopped; no zero-traffic windows fabricated")
                for window in aggregator.drain(time.monotonic()):
                    if len(pending) == pending.maxlen:
                        logger.warning("Network delivery buffer full; dropping oldest window")
                    pending.append(window)
                if pending:
                    batch = list(pending)[:4]
                    request = NetworkBatchRequest(
                        node_id=UUID(identity.node_id),
                        agent_id=UUID(identity.agent_id),
                        sequence=sequence,
                        sent_at=datetime.now(UTC),
                        windows=batch,
                    )
                    try:
                        await client.send_network(request)
                    except ControllerClientError as error:
                        if 400 <= error.status_code < 500 and error.status_code != 429:
                            logger.error(
                                "Network batch permanently rejected (HTTP %d: %s); "
                                "dropping %d windows",
                                error.status_code,
                                error.message,
                                len(batch),
                            )
                            for _ in batch:
                                pending.popleft()
                        else:
                            logger.warning(
                                "Network delivery failed (HTTP %d); windows retained",
                                error.status_code,
                            )
                    except Exception as error:
                        logger.warning(
                            "Network delivery failed (%s); windows retained", type(error).__name__
                        )
                    else:
                        for _ in batch:
                            pending.popleft()
                        sequence += 1
                if window_timing_getter is not None:
                    desired_window, desired_step = window_timing_getter()
                    if (desired_window, desired_step) != (window_seconds, step_seconds):
                        logger.info(
                            "Network timing updated (%ds/%ds -> %ds/%ds); "
                            "reinitializing window aggregator",
                            window_seconds,
                            step_seconds,
                            desired_window,
                            desired_step,
                        )
                        reconfigure_immediately = True
                        break
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if status_callback:
                status_callback("degraded", type(error).__name__)
            logger.warning(
                "Network capture unavailable (%s); resource monitoring continues",
                type(error).__name__,
            )
        finally:
            try:
                await asyncio.to_thread(capture.stop)
            except Exception as error:
                logger.warning("Capture cleanup failed (%s)", type(error).__name__)
        if not stop.is_set() and not reconfigure_immediately:
            await wait_stop(stop, retry)
            retry = min(retry * settings.retry_backoff_factor, settings.retry_max_delay_seconds)
