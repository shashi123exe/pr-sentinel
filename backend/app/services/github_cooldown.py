"""Thread-safe, process-local cooldown tracking for public GitHub API rate limits.

Limitations:
- State is stored in process memory and resets on server restart.
- Appropriate for single-worker deployments (e.g., Render Free Tier ``--workers 1``).
- Multi-worker or multi-replica deployments would require a shared store
  (such as PostgreSQL or Redis) to coordinate cooldown windows across processes.
"""

import email.utils
import math
import threading
from datetime import UTC, datetime, timedelta

_cooldown_lock = threading.Lock()
_public_reset_at: datetime | None = None

DEFAULT_COOLDOWN_SECONDS = 60
MAX_COOLDOWN_SECONDS = 86_400


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def compute_retry_after_seconds(
    reset_at: datetime,
    *,
    now: datetime | None = None,
) -> int:
    """Compute ceiling-based positive retry delay in seconds."""
    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    delta = (_ensure_utc(reset_at) - ref_now).total_seconds()
    if delta <= 0:
        return 0
    return max(1, math.ceil(delta))


def parse_retry_after_header(
    value: str | None,
    *,
    now: datetime | None = None,
) -> datetime | None:
    """Parse HTTP Retry-After header (positive delay seconds or future HTTP-date).

    Returns None for missing, malformed, zero, negative, or expired values so
    they never shorten or override a valid future ``x-ratelimit-reset``.
    """
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None

    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)

    # Numeric delta-seconds form (must be strictly positive)
    try:
        seconds = int(raw)
        if seconds <= 0:
            return None
        return ref_now + timedelta(seconds=min(seconds, MAX_COOLDOWN_SECONDS))
    except ValueError:
        pass

    # HTTP-date form (must be strictly in the future)
    try:
        parsed = email.utils.parsedate_to_datetime(raw)
        if parsed is None:
            return None
        parsed_utc = _ensure_utc(parsed)
        if parsed_utc <= ref_now:
            return None
        max_allowed = ref_now + timedelta(seconds=MAX_COOLDOWN_SECONDS)
        return min(parsed_utc, max_allowed)
    except (TypeError, ValueError, OverflowError):
        return None


def parse_ratelimit_reset_header(
    value: str | None,
    *,
    now: datetime | None = None,
) -> datetime | None:
    """Parse GitHub x-ratelimit-reset Unix epoch header into future UTC datetime."""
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
    remaining_header: str | None = None,
    now: datetime | None = None,
) -> datetime | None:
    """Determine the safest applicable reset deadline from GitHub headers.

    Rules:
    - When primary quota is exhausted (``x-ratelimit-remaining == "0"``), honor
      the latest valid deadline across ``Retry-After`` and ``x-ratelimit-reset``
      so a shorter/negative/expired ``Retry-After`` cannot end cooldown early.
    - When primary quota still has remaining requests (secondary limit), prefer
      ``Retry-After`` and do NOT treat the normal future primary reset timestamp
      as an active limit.
    - When ``x-ratelimit-remaining`` is absent, use ``Retry-After`` if valid,
      otherwise fall back to ``x-ratelimit-reset`` if valid.
    """
    ref_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    retry_dt = parse_retry_after_header(retry_after_header, now=ref_now)
    reset_dt = parse_ratelimit_reset_header(ratelimit_reset_header, now=ref_now)

    rem_clean = remaining_header.strip() if remaining_header is not None else None
    primary_exhausted = rem_clean == "0"

    if primary_exhausted:
        if retry_dt is not None and reset_dt is not None:
            return max(retry_dt, reset_dt)
        return reset_dt or retry_dt

    if rem_clean is not None and rem_clean != "":
        # Primary quota still available (e.g. secondary/abuse limit).
        return retry_dt

    return retry_dt or reset_dt


def format_utc_reset(reset_at: datetime) -> str:
    """Format UTC reset timestamp rounded up to the minute so it is never early."""
    dt = _ensure_utc(reset_at)
    if dt.second > 0 or dt.microsecond > 0:
        dt = dt.replace(second=0, microsecond=0) + timedelta(minutes=1)
    return dt.strftime("%Y-%m-%d %H:%M UTC")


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
        remaining_seconds = compute_retry_after_seconds(_public_reset_at, now=ref_now)
        return True, _public_reset_at, remaining_seconds


def clear_public_github_cooldown() -> None:
    """Clear public GitHub cooldown state (used in tests and recovery)."""
    global _public_reset_at
    with _cooldown_lock:
        _public_reset_at = None
