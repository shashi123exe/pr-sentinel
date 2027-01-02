"""Thread-safe cooldown tracking for public GitHub API rate limits."""

import email.utils
import math
import threading
from datetime import UTC, datetime, timedelta

_cooldown_lock = threading.Lock()
_public_reset_at: datetime | None = None

DEFAULT_COOLDOWN_SECONDS = 60
MAX_COOLDOWN_SECONDS = 3600


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def parse_retry_after_header(
    value: str | None,
    *,
    now: datetime | None = None,
) -> datetime | None:
    """Parse HTTP Retry-After header (delay seconds or HTTP-date) into UTC datetime."""
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None

    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)

    # Numeric delta-seconds form
    try:
        seconds = int(raw)
        if seconds <= 0:
            return ref_now + timedelta(seconds=1)
        return ref_now + timedelta(seconds=min(seconds, MAX_COOLDOWN_SECONDS))
    except ValueError:
        pass

    # HTTP-date form
    try:
        parsed = email.utils.parsedate_to_datetime(raw)
        if parsed is None:
            return None
        parsed_utc = _ensure_utc(parsed)
        if parsed_utc <= ref_now:
            return ref_now + timedelta(seconds=1)
        max_allowed = ref_now + timedelta(seconds=MAX_COOLDOWN_SECONDS)
        return min(parsed_utc, max_allowed)
    except (TypeError, ValueError, OverflowError):
        return None


def parse_ratelimit_reset_header(
    value: str | None,
    *,
    now: datetime | None = None,
) -> datetime | None:
    """Parse GitHub x-ratelimit-reset Unix epoch header into UTC datetime."""
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None

    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    try:
        epoch = int(raw)
        if epoch <= 0:
            return None
        reset_dt = datetime.fromtimestamp(epoch, tz=UTC)
        if reset_dt <= ref_now:
            return None
        max_allowed = ref_now + timedelta(seconds=MAX_COOLDOWN_SECONDS)
        return min(reset_dt, max_allowed)
    except (ValueError, OSError, OverflowError):
        return None


def parse_rate_limit_reset(
    retry_after_header: str | None,
    ratelimit_reset_header: str | None,
    *,
    now: datetime | None = None,
) -> datetime | None:
    """Determine best reset timestamp from Retry-After and x-ratelimit-reset."""
    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    return parse_retry_after_header(
        retry_after_header, now=ref_now
    ) or parse_ratelimit_reset_header(ratelimit_reset_header, now=ref_now)


def format_utc_reset(reset_at: datetime) -> str:
    """Format a UTC reset timestamp concisely for server error strings."""
    return _ensure_utc(reset_at).strftime("%Y-%m-%d %H:%M UTC")


def record_public_github_rate_limit(
    reset_at: datetime | None,
    *,
    now: datetime | None = None,
    default_seconds: int = DEFAULT_COOLDOWN_SECONDS,
    max_seconds: int = MAX_COOLDOWN_SECONDS,
) -> datetime:
    """Activate or extend the temporary public GitHub rate-limit cooldown."""
    global _public_reset_at
    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    max_allowed = ref_now + timedelta(seconds=max_seconds)

    if reset_at is None:
        candidate = ref_now + timedelta(seconds=default_seconds)
    else:
        normalized = _ensure_utc(reset_at)
        if normalized <= ref_now:
            candidate = ref_now + timedelta(seconds=default_seconds)
        else:
            candidate = min(normalized, max_allowed)

    with _cooldown_lock:
        if _public_reset_at is not None and _public_reset_at > ref_now:
            _public_reset_at = max(_public_reset_at, candidate)
        else:
            _public_reset_at = candidate
        return _public_reset_at


def get_public_github_cooldown_state(
    now: datetime | None = None,
) -> tuple[bool, datetime | None, int]:
    """Return (is_active, reset_at_utc, retry_after_seconds) for public GitHub."""
    global _public_reset_at
    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    with _cooldown_lock:
        if _public_reset_at is None:
            return False, None, 0
        if ref_now >= _public_reset_at:
            _public_reset_at = None
            return False, None, 0
        remaining_seconds = max(
            1, math.ceil((_public_reset_at - ref_now).total_seconds())
        )
        return True, _public_reset_at, remaining_seconds


def clear_public_github_cooldown() -> None:
    """Clear public GitHub cooldown state (used in tests and recovery)."""
    global _public_reset_at
    with _cooldown_lock:
        _public_reset_at = None
