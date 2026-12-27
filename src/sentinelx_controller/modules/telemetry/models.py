"""SQLAlchemy model for Telemetry metric samples."""

import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from sentinelx_controller.infrastructure.database.base import Base


class TelemetryMetricSampleModel(Base):
    """Database table storing time-series metric measurements from nodes."""

    __tablename__ = "telemetry_metric_samples"
    __table_args__ = (
        UniqueConstraint("node_id", "observed_at", name="uq_metric_node_observed"),
        Index("idx_telemetry_node_time", "node_id", "observed_at"),
        Index("idx_telemetry_retention", "received_at"),
    )

    id: Mapped[int] = mapped_column(
        BigInteger().with_variant(Integer, "sqlite"),
        primary_key=True,
        autoincrement=True,
    )
    node_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("nodes.id", ondelete="CASCADE"),
        nullable=False,
    )
    observed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
    )
    cpu_usage_pct: Mapped[float] = mapped_column(
        Float,
        nullable=False,
    )
    memory_usage_pct: Mapped[float] = mapped_column(
        Float,
        nullable=False,
    )
    disk_usage_pct: Mapped[float | None] = mapped_column(
        Float,
        nullable=True,
    )
    network_rx_bytes: Mapped[int | None] = mapped_column(
        BigInteger,
        nullable=True,
    )
    network_tx_bytes: Mapped[int | None] = mapped_column(
        BigInteger,
        nullable=True,
    )
    top_process_name: Mapped[str | None] = mapped_column(String(64))
    top_process_pid: Mapped[int | None] = mapped_column(Integer)
    top_process_cpu_percent: Mapped[float | None] = mapped_column(Float)
    top_process_memory_percent: Mapped[float | None] = mapped_column(Float)
    top_process_count: Mapped[int | None] = mapped_column(Integer)
    top_process_cgroup: Mapped[str | None] = mapped_column(String(128))
