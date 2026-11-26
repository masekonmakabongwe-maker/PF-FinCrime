"""Business-day arithmetic for statutory clocks.

A business day is Monday to Friday that is not a public holiday of the region.
Holidays are the national public holidays 2026 of South Africa, the United Kingdom
(England and Wales) and India (central government gazetted holidays plus the
widely observed festivals), as lists so they can be extended per bank later.

Regions are the case `region_code` (AFR-SA, EUR-UK, APAC-IN) or a country code
(ZA, UK/GB, IN); anything else counts Monday to Friday only.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from .stages import zone_for

# ----------------------------------------------------------------------------- national public holidays 2026
HOLIDAYS: dict[str, list[date]] = {
    # South Africa (Public Holidays Act: a Sunday holiday moves to the Monday)
    "ZA": [
        date(2026, 1, 1),    # New Year's Day
        date(2026, 3, 21),   # Human Rights Day
        date(2026, 4, 3),    # Good Friday
        date(2026, 4, 6),    # Family Day
        date(2026, 4, 27),   # Freedom Day
        date(2026, 5, 1),    # Workers' Day
        date(2026, 6, 16),   # Youth Day
        date(2026, 8, 9),    # National Women's Day (Sunday)
        date(2026, 8, 10),   # National Women's Day observed
        date(2026, 9, 24),   # Heritage Day
        date(2026, 12, 16),  # Day of Reconciliation
        date(2026, 12, 25),  # Christmas Day
        date(2026, 12, 26),  # Day of Goodwill
    ],
    # United Kingdom, England and Wales bank holidays
    "UK": [
        date(2026, 1, 1),    # New Year's Day
        date(2026, 4, 3),    # Good Friday
        date(2026, 4, 6),    # Easter Monday
        date(2026, 5, 4),    # Early May bank holiday
        date(2026, 5, 25),   # Spring bank holiday
        date(2026, 8, 31),   # Summer bank holiday
        date(2026, 12, 25),  # Christmas Day
        date(2026, 12, 28),  # Boxing Day (substitute day, 26 Dec is a Saturday)
    ],
    # India, national (gazetted central) holidays and the widely observed festivals
    "IN": [
        date(2026, 1, 1),    # New Year's Day (bank holiday in most states)
        date(2026, 1, 26),   # Republic Day
        date(2026, 3, 4),    # Holi
        date(2026, 4, 3),    # Good Friday
        date(2026, 8, 15),   # Independence Day
        date(2026, 10, 2),   # Gandhi Jayanti
        date(2026, 10, 20),  # Dussehra
        date(2026, 11, 8),   # Diwali
        date(2026, 12, 25),  # Christmas Day
    ],
}

_REGION_TO_COUNTRY = {"AFR-SA": "ZA", "EUR-UK": "UK", "APAC-IN": "IN", "ZA": "ZA", "UK": "UK", "GB": "UK", "IN": "IN"}


def country_for(region: str | None) -> str | None:
    return _REGION_TO_COUNTRY.get((region or "").upper())


def holidays_for(region: str | None) -> set[date]:
    return set(HOLIDAYS.get(country_for(region) or "", []))


def is_business_day(day: date, region: str | None) -> bool:
    return day.weekday() < 5 and day not in holidays_for(region)


# ----------------------------------------------------------------------------- helpers
def _tz(region: str | None) -> ZoneInfo:
    return ZoneInfo(zone_for(region) if region and "-" in region else {"ZA": "Africa/Johannesburg", "UK": "Europe/London", "IN": "Asia/Kolkata"}.get((region or "").upper(), "UTC"))


def _aware(value: datetime | date | str) -> datetime:
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if isinstance(value, date) and not isinstance(value, datetime):
        value = datetime(value.year, value.month, value.day)
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value


def local_date(value: datetime | date | str, region: str | None) -> date:
    """The calendar date of an instant in the region's time zone."""
    return _aware(value).astimezone(_tz(region)).date()


# ----------------------------------------------------------------------------- the arithmetic
def business_days_between(start: datetime | date | str, end: datetime | date | str, region: str | None) -> int:
    """Business days after `start`'s date up to and including `end`'s date (negative when end is earlier)."""
    a, b = local_date(start, region), local_date(end, region)
    sign = 1
    if b < a:
        a, b, sign = b, a, -1
    n = 0
    day = a + timedelta(days=1)
    while day <= b:
        if is_business_day(day, region):
            n += 1
        day += timedelta(days=1)
    return sign * n


def add_business_days(start: datetime | date | str, n: int, region: str | None) -> datetime:
    """`n` business days after `start` (the same wall-clock time, in the region's zone)."""
    at = _aware(start).astimezone(_tz(region))
    step = 1 if n >= 0 else -1
    left = abs(int(n))
    while left > 0:
        at = at + timedelta(days=step)
        if is_business_day(at.date(), region):
            left -= 1
    return at


def deadline_label(deadline_at: datetime | date | str | None, now: datetime | None, region: str | None) -> dict | None:
    """Countdown for a deadline: {business_days_left, calendar_hours_left, overdue, label}. None when no deadline."""
    if deadline_at is None:
        return None
    now = _aware(now or datetime.now(timezone.utc))
    due = _aware(deadline_at)
    hours = round((due - now).total_seconds() / 3600, 1)
    days = business_days_between(now, due, region)
    today = local_date(now, region) == local_date(due, region)
    overdue = due < now
    if today:
        label = "due today"
    elif overdue:
        n = abs(days)
        label = f"overdue by {n} business day{'s' if n != 1 else ''}" if n else "overdue"
    else:
        label = f"{days} business day{'s' if days != 1 else ''} left" if days else f"due in {max(int(hours), 0)} h"
    return {"business_days_left": days, "calendar_hours_left": hours, "overdue": overdue, "label": label}
