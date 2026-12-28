"""Agent contracts for SentinelX.
Data models for Agent enrollment and heartbeat.
"""

import ipaddress
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import AfterValidator, Field

from sentinelx_common.contracts.base import SentinelXBaseModel
from sentinelx_common.contracts.defense import AgentCommandContract


def interface_ip(value: str) -> str:
    ip = ipaddress.ip_address(value)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if (
        ip.is_loopback or ip.is_unspecified or ip.is_link_local or ip.is_multicast
        or ip.is_reserved or "%" in value or int(ip) == 0xFFFFFFFF
    ):
        raise ValueError("Expected a usable interface address")
    return str(ip)


InterfaceIP = Annotated[str, AfterValidator(interface_ip)]


class EnrollmentStatus(StrEnum):
    """Lifecycle status of an agent enrollment token."""

    PENDING = "pending"
    APPROVED = "approved"
    REVOKED = "revoked"
    EXPIRED = "expired"


class EnrollmentTokenCreateRequest(SentinelXBaseModel):
    """Request data to generate an enrollment token for a node."""

    expires_in_hours: int = Field(
        default=24,
        ge=1,
        le=720,
        description="Token validity lifetime in hours (1-720)",
    )


class EnrollmentTokenResponse(SentinelXBaseModel):
    """Response data containing issued enrollment token details."""

    token_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Enrollment record UUID string",
    )
    node_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Node UUID string",
    )
    enrollment_token: str = Field(
        ...,
        description="Secret enrollment token",
    )
    status: EnrollmentStatus = Field(
        default=EnrollmentStatus.PENDING,
        description="Current status of the token",
    )
    expires_at: datetime = Field(
        ...,
        description="Token expiration timestamp in UTC",
    )
    enrolled_at: datetime | None = Field(
        default=None,
        description="Time of enrollment in UTC",
    )
    created_at: datetime = Field(
        ...,
        description="Token creation timestamp in UTC",
    )


class AgentEnrollRequest(SentinelXBaseModel):
    """Request data to enroll a new Agent with the Controller."""

    node_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Node UUID string",
    )

    enrollment_token: str = Field(
        ...,
        min_length=1,
        max_length=255,
        description="Secret token to authorize enrollment",
    )
    agent_version: str = Field(
        default="0.1.0",
        max_length=32,
        description="Agent software version",
    )
    hostname: str = Field(
        ...,
        min_length=1,
        max_length=255,
        description="Hostname of the Linux machine",
    )
    os_info: str | None = Field(
        default=None,
        max_length=255,
        description="Operating system description",
    )
    addresses: list[InterfaceIP] | None = Field(default=None, max_length=32)
    hardware_info: dict[str, int] | None = Field(
        default=None,
        description="Host hardware capacity (cpu_cores, total_memory_bytes, total_disk_bytes)",
    )


class AgentEnrollResponse(SentinelXBaseModel):
    """Response data returned after successful enrollment."""

    agent_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Agent UUID string",
    )
    node_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Node UUID string",
    )
    status: str = Field(
        default="enrolled",
        description="Enrollment status (e.g. enrolled)",
    )
    heartbeat_interval_seconds: int = Field(
        default=7,
        ge=1,
        le=3600,
        description="How often the agent should send hearbeats in seconds",
    )
    enrolled_at: datetime = Field(
        ...,
        description="Enrollment time in UTC",
    )


RuntimeState = Literal["disabled", "starting", "ready", "degraded"]


class AgentRuntimeStatus(SentinelXBaseModel):
    """Operational readiness is independent of heartbeat liveness."""

    resource: RuntimeState = "starting"
    network: RuntimeState = "disabled"
    executor: RuntimeState = "starting"
    network_error: str | None = Field(default=None, max_length=160)
    resource_observed_at: datetime | None = None


class RunningCadence(SentinelXBaseModel):
    """Agent-reported runtime values, independent of desired settings."""

    telemetry: float = Field(gt=0)
    window: int = Field(gt=0)
    step: int = Field(gt=0)


class HeartbeatRequest(SentinelXBaseModel):
    """Heartbeat message sent by Agent to show it is alive."""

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
        description="Message counter starting from 1",
    )
    sent_at: datetime = Field(
        ...,
        description="Time when Agent sent the heartbeat in UTC",
    )
    supported_actions: list[str] = Field(default_factory=list, max_length=16)
    runtime_status: AgentRuntimeStatus | None = None
    running_cadence: RunningCadence | None = None
    executor_mode: str = Field(default="unknown", max_length=20)
    command_protocol_version: int = Field(default=1, ge=1, le=2)
    addresses: list[InterfaceIP] | None = Field(default=None, max_length=32)
    hardware_info: dict[str, int] | None = Field(
        default=None,
        description="Optional host hardware capacity snapshot",
    )


class HeartbeatResponse(SentinelXBaseModel):
    """Response from Controller confirming heartbeat was received."""

    status: str = Field(
        default="ok",
        description="Status response (e.g. ok)",
    )
    received_at: datetime = Field(
        ...,
        description="Time when Controller received the heartbeat in UTC",
    )

    next_interval_seconds: int = Field(
        default=7,
        ge=1,
        le=3600,
        description="Next heartbeat interval in seconds",
    )
    telemetry_interval_seconds: float | None = Field(
        default=None,
        ge=1.0,
        le=3600.0,
        description="Configured telemetry collection interval pushed from Controller profile",
    )
    network_window_seconds: int | None = Field(
        default=None,
        ge=1,
        le=300,
        description="Configured network sliding window length pushed from Controller profile",
    )
    network_step_seconds: int | None = Field(
        default=None,
        ge=1,
        le=300,
        description="Configured network sliding window step pushed from Controller profile",
    )
    commands: list[AgentCommandContract] = Field(
        default_factory=list,
        description="Pending defense commands to be executed by this agent",
    )
