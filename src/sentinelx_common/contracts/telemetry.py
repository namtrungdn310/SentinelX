"""Telemetry and metric contracts for SentinelX.
Data models for CPU, RAM, Disk, and Network metrics sent in batches.
"""

from datetime import UTC, datetime

from pydantic import AwareDatetime, Field, field_validator

from sentinelx_common.contracts.base import SentinelXBaseModel


class ServiceMemory(SentinelXBaseModel):
    """One monitored systemd unit, measured from cgroup v2 by the agent."""

    unit: str = Field(pattern=r"^[a-zA-Z0-9_.@-]{1,120}\.service$")
    current_bytes: int = Field(ge=0)
    high_bytes: int = Field(gt=0)

    @property
    def percent(self) -> float:
        return min(100.0, 100 * self.current_bytes / self.high_bytes)


class MetricSample(SentinelXBaseModel):
    """Single measurement of machine metrics at one moment."""

    observed_at: AwareDatetime = Field(
        ...,
        description="Time when metrics were collected in UTC",
    )

    @field_validator("observed_at")
    @classmethod
    def observed_at_utc(cls, value: datetime) -> datetime:
        return value.astimezone(UTC)
    cpu_percent: float = Field(
        ...,
        ge=0.0,
        le=100.0,
        description="CPU usage percentage from 0.0 to 100.0",
    )

    memory_percent: float = Field(
        ...,
        ge=0.0,
        le=100.0,
        description="RAM usage percentage from 0.0 to 100.0",
    )
    service_memory: ServiceMemory | None = None
    disk_percent: float | None = Field(
        default=None,
        ge=0.0,
        le=100.0,
        description="Disk usage percentage from 0.0 to 100.0; null if unavailable",
    )

    network_tx_bytes: int | None = Field(
        default=None,
        ge=0,
        description="Bytes sent since previous check; null if unavailable or rebasing",
    )

    network_rx_bytes: int | None = Field(
        default=None,
        ge=0,
        description="Bytes received since previous check; null if unavailable or rebasing",
    )

    top_process_name: str | None = Field(
        default=None,
        max_length=64,
        description="Name of top resource-consuming process if captured",
    )

    top_process_pid: int | None = Field(
        default=None,
        ge=0,
        description="PID of top resource-consuming process if captured",
    )

    top_process_cpu_percent: float | None = Field(
        default=None,
        ge=0.0,
        description="Total CPU percentage consumed by the top process group",
    )

    top_process_memory_percent: float | None = Field(
        default=None,
        ge=0.0,
        description="Total Memory (RAM) percentage consumed by the top process group",
    )

    top_process_count: int | None = Field(
        default=None,
        ge=1,
        description="Number of worker processes in the top process group",
    )

    top_process_cgroup: str | None = Field(
        default=None,
        max_length=128,
        description="Cgroup service identifier if detected",
    )


class MetricBatchRequest(SentinelXBaseModel):
    """Batch of metric samples sent from Agent to Controller."""

    node_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Node UUID string",
    )
    agent_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Agent UUID string",
    )

    sequence: int = Field(
        ...,
        ge=1,
        description="Message counter strating from 1",
    )

    sent_at: datetime = Field(
        ...,
        description="Time when batch was sent in UTC",
    )
    samples: list[MetricSample] = Field(
        ...,
        min_length=1,
        max_length=1000,
        description="List of metric samples (must have at least 1)",
    )


class MetricBatchResponse(SentinelXBaseModel):
    """Response from Controller confirming metrics were saved."""

    status: str = Field(
        default="ok",
        description="Status response (e.g. ok)",
    )
    processed_count: int = Field(
        ...,
        ge=0,
        description="Number of metric samples saved",
    )
    received_at: datetime = Field(
        ...,
        description="Time when Controller received the batch in UTC",
    )


class MetricQueryResponse(SentinelXBaseModel):
    """Query result containing time-series metric samples for a node."""

    node_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Node UUID string",
    )
    count: int = Field(
        ...,
        ge=0,
        description="Total number of returned metric samples",
    )
    samples: list[MetricSample] = Field(
        default_factory=list,
        description="Time-series samples ordered by observed_at descending",
    )
