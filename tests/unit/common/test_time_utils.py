"""Tests for time helper functions."""

from datetime import UTC, datetime, timedelta, timezone

from sentinelx_common.utils.time import ensure_utc


def test_ensure_utc_naive_and_aware() -> None:
    """Test that naive datetime is given UTC, and aware is converted."""
    naive = datetime(2026, 1, 1, 12, 0, 0)
    aware = ensure_utc(naive)
    assert aware.tzinfo == UTC
    assert aware.hour == 12

    tz_plus_7 = timezone(timedelta(hours=7))
    dt_vn = datetime(2026, 1, 1, 19, 0, 0, tzinfo=tz_plus_7)
    converted = ensure_utc(dt_vn)
    assert converted.tzinfo == UTC
    assert converted.hour == 12
