"""SQLAlchemy model for Project entity."""

import uuid
from typing import TYPE_CHECKING, Any

from sqlalchemy import JSON, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column, relationship

from sentinelx_controller.infrastructure.database.base import Base, TimestampMixin

if TYPE_CHECKING:
    from sentinelx_controller.modules.nodes.models import NodeModel


class ProjectModel(Base, TimestampMixin):
    """Database table storing project metadata."""

    __tablename__ = "projects"
    lb_endpoint: Mapped[str | None] = mapped_column(String(255), unique=True)

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    name: Mapped[str] = mapped_column(
        String(100),
        unique=True,
        nullable=False,
        index=True,
    )
    description: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
    )
    lb_config: Mapped[dict[str, Any]] = mapped_column(
        JSON,
        default=dict,
        nullable=False,
    )

    # Relationships
    nodes: Mapped[list["NodeModel"]] = relationship(
        "NodeModel",
        back_populates="project",
        cascade="all, delete-orphan",
    )
