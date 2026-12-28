"""Explicit, project-scoped selections for dashboard history cleanup."""

from uuid import UUID

from pydantic import Field

from sentinelx_common.contracts.base import SentinelXBaseModel


class HistorySelection(SentinelXBaseModel):
    project_id: UUID
    ids: set[UUID] = Field(min_length=1, max_length=1000)
