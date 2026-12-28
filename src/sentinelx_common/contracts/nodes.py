import ipaddress
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal

from pydantic import Field, field_validator

from sentinelx_common.contracts.base import SentinelXBaseModel

NodeLBRoleType = Literal["standalone", "lb_backend"]


def _validate_ip_literal(value: str) -> str:
    cleaned = value.strip()
    try:
        return str(ipaddress.ip_address(cleaned))
    except ValueError as err:
        raise ValueError("Invalid IPv4 or IPv6 address") from err


class NodeStatus(StrEnum):
    """Current status of a managed node."""

    UNENROLLED = "unenrolled"
    ONLINE = "online"
    OFFLINE = "offline"


class NodeRegisterRequest(SentinelXBaseModel):
    """Request data to register a new Linux node."""

    project_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Project UUID string",
    )

    hostname: str = Field(
        ...,
        min_length=1,
        max_length=36,
        description="Node hostname (e.g. server-01)",
    )

    ip_address: str = Field(
        ...,
        min_length=2,
        max_length=45,
        description="Node IP address (IPv4 or IPv6)",
    )

    os_info: str | None = Field(
        default=None,
        max_length=255,
        description="Operating system description (e.g. Ubuntu 22.04 LTS)",
    )

    lb_role: NodeLBRoleType = Field(
        default="standalone",
        description="Whether this node serves as an upstream backend in the project Load Balancer",
    )
    lb_backend_port: int = Field(
        default=8080,
        ge=1,
        le=65535,
        description="Application HTTP port when lb_role is lb_backend",
    )
    lb_health_path: str | None = Field(
        default=None,
        max_length=255,
        description="Optional HTTP health probe path override for this backend",
    )

    @field_validator("ip_address")
    @classmethod
    def validate_ip_address(cls, value: str) -> str:
        return _validate_ip_literal(value)


class NodeProvisionRequest(SentinelXBaseModel):
    project_id: str = Field(min_length=36, max_length=36)
    display_name: str | None = Field(default=None, min_length=1, max_length=60)


class NodeUpdateRequest(SentinelXBaseModel):
    """Partial update request for a registered node."""

    display_name: str | None = Field(default=None, min_length=1, max_length=60)
    hostname: str | None = Field(default=None, min_length=1, max_length=36)
    ip_address: str | None = Field(default=None, min_length=2, max_length=45)
    os_info: str | None = Field(default=None, max_length=255)
    lb_role: NodeLBRoleType | None = None
    lb_backend_ip: str | None = Field(default=None, max_length=45)
    lb_backend_port: int | None = Field(default=None, ge=1, le=65535)
    lb_health_path: str | None = Field(default=None, max_length=255)

    @field_validator("ip_address", "lb_backend_ip")
    @classmethod
    def validate_ip_address(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _validate_ip_literal(value)


class NodeResponse(SentinelXBaseModel):
    """Response data with node details."""

    lb_admin_enabled: bool = True

    agent_capabilities: dict[str, Any] = Field(default_factory=dict)

    node_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Node UUID string",
    )

    project_id: str = Field(
        ...,
        min_length=36,
        max_length=36,
        description="Project UUID string",
    )

    hostname: str = Field(..., description="Node hostname")
    display_name: str | None = Field(default=None, description="Optional dashboard label")

    ip_address: str | None = Field(..., description="Registered or preferred observed address")
    lb_backend_ip: str | None = None

    def host_addresses(self) -> list[str]:
        addresses = self.agent_capabilities.get("addresses", [])
        return list(dict.fromkeys(
            ip for ip in (self.ip_address, self.lb_backend_ip, *addresses) if isinstance(ip, str)
        ))

    status: NodeStatus = Field(default=NodeStatus.UNENROLLED, description="Current node status")

    os_info: str | None = Field(default=None, description="Operating system description")

    lb_role: NodeLBRoleType = Field(
        default="standalone",
        description="Load Balancer pool role",
    )
    lb_backend_port: int = Field(
        default=8080,
        description="Application HTTP port for LB backend",
    )
    lb_health_path: str | None = Field(
        default=None,
        description="Optional HTTP health check path override",
    )

    last_seen: datetime | None = Field(default=None, description="Last heartbeat time in UTC")

    created_at: datetime = Field(..., description="Node creation time in UTC")


class NodeProvisionResponse(SentinelXBaseModel):
    node: NodeResponse
    enrollment_token: str
    expires_at: datetime
