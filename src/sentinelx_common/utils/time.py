"""Date and time helper functions.

All services must use UTC time with timezone info.
"""

from datetime import UTC, datetime


def ensure_utc(dt: datetime) -> datetime:
    """Make sure datetime has UTC timezone.

    If naive (no timezone), set it to UTC.
    If it has another timezone, convert it to UTC.
    """
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)
