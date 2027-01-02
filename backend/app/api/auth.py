"""Authentication, authorization, capabilities, and visitor session ownership."""

import hashlib
import hmac
import re
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import PublicUsageEvent, Review, ReviewStatus
from app.db.session import get_db
from app.errors import AppError
from app.rate_limit import limiter
from app.services.github_cooldown import get_public_github_cooldown_state

VISITOR_COOKIE_NAME = "pr_sentinel_visitor"
VISITOR_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 3600  # 30 days
_VISITOR_TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{32,128}$")

router = APIRouter(tags=["auth"])


@dataclass(frozen=True)
class CallerContext:
    """Resolved request identity for authorization and visibility filtering."""

    is_admin: bool
    visitor_session_hash: str | None = None
    ip_hash: str | None = None


class PublicLimitsOut(BaseModel):
    """Public demo usage limits and remaining capacity snapshot."""

    max_files: int
    max_diff_bytes: int
    global_daily_reviews_limit: int
    global_daily_reviews_remaining: int | None
    visitor_daily_reviews_limit: int
    visitor_daily_reviews_remaining: int | None
    max_concurrent_reviews: int
    active_reviews_count: int
    ai_daily_requests_limit: int
    ai_daily_requests_remaining: int | None
    next_quota_reset_at: datetime | None = None


class CapabilitiesOut(BaseModel):
    """Non-secret server capability snapshot for frontend mode negotiation."""

    public_demo_mode: bool
    public_submissions_enabled: bool
    public_submissions_available: bool
    published_examples_count: int
    published_examples_available: bool
    ai_review_available: bool
    ai_review_mode: str = Field(
        description="ai_assisted | static_only | quota_exhausted"
    )
    allowed_ai_models: list[str]
    authenticated_admin: bool
    admin_auth_configured: bool
    public_github_rate_limited: bool = False
    public_github_retry_after_seconds: int | None = None
    public_github_reset_at: datetime | None = None
    limits: PublicLimitsOut


def _extract_provided_token(request: Request) -> str | None:
    """Extract token from X-Access-Token header or Authorization: Bearer fallback."""
    provided_token = request.headers.get("X-Access-Token")
    if provided_token:
        return provided_token

    auth_header = request.headers.get("Authorization")
    if auth_header:
        parts = auth_header.split()
        if len(parts) == 2 and parts[0].lower() == "bearer":
            return parts[1].strip()
    return None


def _get_expected_admin_secret(settings: Settings) -> str | None:
    """Return stripped APP_ACCESS_TOKEN if configured and non-empty."""
    configured_token = settings.APP_ACCESS_TOKEN
    if not configured_token:
        return None
    expected_secret = configured_token.get_secret_value().strip()
    return expected_secret if expected_secret else None


def verify_access_token(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """Verify shared access token if APP_ACCESS_TOKEN is configured (Private Mode).

    When APP_ACCESS_TOKEN is not configured or empty in private mode, access gating
    is disabled for local development compatibility.
    """
    expected_secret = _get_expected_admin_secret(settings)
    if not expected_secret:
        return

    provided_token = _extract_provided_token(request)
    if not provided_token:
        raise AppError(
            code="unauthorized",
            message=(
                "Access token required. Please provide a valid 'X-Access-Token' header."
            ),
            status_code=status.HTTP_401_UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not secrets.compare_digest(
        provided_token.strip().encode("utf-8"), expected_secret.encode("utf-8")
    ):
        raise AppError(
            code="unauthorized",
            message="Invalid access token.",
            status_code=status.HTTP_401_UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )


def require_admin(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> None:
    """Enforce administrator authentication, failing closed in public demo mode."""
    if not settings.PUBLIC_DEMO_MODE:
        verify_access_token(request, settings)
        return

    expected_secret = _get_expected_admin_secret(settings)
    if not expected_secret:
        raise AppError(
            code="admin_auth_unavailable",
            message=(
                "Administrator access is disabled because APP_ACCESS_TOKEN "
                "is not configured."
            ),
            status_code=status.HTTP_403_FORBIDDEN,
        )

    provided_token = _extract_provided_token(request)
    if not provided_token:
        raise AppError(
            code="unauthorized",
            message=(
                "Administrator access token required. Please provide 'X-Access-Token'."
            ),
            status_code=status.HTTP_401_UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not secrets.compare_digest(
        provided_token.strip().encode("utf-8"), expected_secret.encode("utf-8")
    ):
        raise AppError(
            code="unauthorized",
            message="Invalid administrator access token.",
            status_code=status.HTTP_401_UNAUTHORIZED,
            headers={"WWW-Authenticate": "Bearer"},
        )


def is_authenticated_admin(request: Request, settings: Settings) -> bool:
    """Check whether the request carries valid administrator credentials."""
    expected_secret = _get_expected_admin_secret(settings)
    if not expected_secret:
        return not settings.PUBLIC_DEMO_MODE

    provided_token = _extract_provided_token(request)
    if not provided_token:
        return False

    return secrets.compare_digest(
        provided_token.strip().encode("utf-8"), expected_secret.encode("utf-8")
    )


def _get_session_hmac_key(settings: Settings) -> bytes | None:
    """Return optional HMAC signing key for visitor session cookies."""
    if not settings.PUBLIC_SESSION_SECRET:
        return None
    raw = settings.PUBLIC_SESSION_SECRET.get_secret_value().strip()
    return raw.encode("utf-8") if raw else None


def issue_visitor_session(settings: Settings) -> tuple[str, str]:
    """Generate a visitor cookie token and its canonical SHA-256 session hash."""
    raw = secrets.token_urlsafe(32)
    session_hash = hash_visitor_token(raw)
    hmac_key = _get_session_hmac_key(settings)
    if hmac_key:
        sig = hmac.new(hmac_key, raw.encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{raw}.{sig}", session_hash
    return raw, session_hash


def hash_visitor_token(raw_token: str) -> str:
    """Hash a validated visitor session token for database storage."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def extract_visitor_session_hash(request: Request, settings: Settings) -> str | None:
    """Validate visitor HttpOnly cookie and return its SHA-256 digest."""
    cookie_val = request.cookies.get(VISITOR_COOKIE_NAME)
    if not cookie_val:
        return None

    hmac_key = _get_session_hmac_key(settings)
    if "." in cookie_val:
        raw, sig = cookie_val.split(".", 1)
        if not _VISITOR_TOKEN_RE.match(raw):
            return None
        if hmac_key:
            expected_sig = hmac.new(
                hmac_key, raw.encode("utf-8"), hashlib.sha256
            ).hexdigest()
            if not secrets.compare_digest(sig, expected_sig):
                return None
        elif not re.fullmatch(r"[0-9a-f]{64}", sig):
            return None
        return hash_visitor_token(raw)

    if hmac_key:
        # Signed cookies are mandatory when PUBLIC_SESSION_SECRET is configured
        return None
    if not _VISITOR_TOKEN_RE.match(cookie_val):
        return None
    return hash_visitor_token(cookie_val)


def set_visitor_cookie(
    response: Response,
    cookie_token: str,
    request: Request,
    settings: Settings,
) -> None:
    """Attach an HttpOnly, SameSite=Lax anonymous visitor session cookie."""
    if settings.PUBLIC_COOKIE_SECURE is not None:
        is_secure = settings.PUBLIC_COOKIE_SECURE
    else:
        proto = request.headers.get("x-forwarded-proto", "").lower()
        is_secure = request.url.scheme == "https" or proto == "https"

    response.set_cookie(
        key=VISITOR_COOKIE_NAME,
        value=cookie_token,
        max_age=VISITOR_COOKIE_MAX_AGE_SECONDS,
        httponly=True,
        samesite="lax",
        secure=is_secure,
        path="/",
    )


def hash_client_ip(ip_address: str | None) -> str | None:
    """Hash client IP for rolling quota enforcement without storing raw PII."""
    if not ip_address or not ip_address.strip():
        return None
    return hashlib.sha256(ip_address.strip().encode("utf-8")).hexdigest()


def resolve_caller(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> CallerContext:
    """Resolve caller identity across private mode and public demo mode."""
    if not settings.PUBLIC_DEMO_MODE:
        verify_access_token(request, settings)
        return CallerContext(is_admin=True)

    admin_ok = is_authenticated_admin(request, settings)
    visitor_hash = extract_visitor_session_hash(request, settings)
    client_ip = request.client.host if request.client else None
    return CallerContext(
        is_admin=admin_ok,
        visitor_session_hash=visitor_hash,
        ip_hash=hash_client_ip(client_ip),
    )


def can_view_review(review: Review, caller: CallerContext) -> bool:
    """Return True if caller is authorized to inspect the given review."""
    if caller.is_admin:
        return True
    if bool(review.is_published_example):
        return True
    if (
        caller.visitor_session_hash
        and review.owner_session_hash
        and secrets.compare_digest(
            caller.visitor_session_hash, review.owner_session_hash
        )
    ):
        return True
    return False


def ensure_review_access(review: Review, caller: CallerContext) -> None:
    """Raise HTTP 403 if the caller is not permitted to access this review."""
    if not can_view_review(review, caller):
        raise AppError(
            code="forbidden",
            message="You do not have permission to access this private review.",
            status_code=status.HTTP_403_FORBIDDEN,
        )


def _normalize_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


@router.post("/auth/verify", status_code=status.HTTP_200_OK)
@limiter.limit("10/minute")
def verify_admin_credentials(
    request: Request,
    response: Response,
    _: Annotated[None, Depends(require_admin)],
) -> dict[str, str | bool]:
    """Explicitly validate administrator token credentials."""
    return {"authenticated": True, "role": "admin"}


@router.get(
    "/capabilities",
    response_model=CapabilitiesOut,
    status_code=status.HTTP_200_OK,
)
def get_capabilities(
    request: Request,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> CapabilitiesOut:
    """Return safe public/admin capability metadata without leaking secrets."""
    admin_configured = _get_expected_admin_secret(settings) is not None
    admin_auth = is_authenticated_admin(request, settings)
    visitor_hash = (
        extract_visitor_session_hash(request, settings)
        if settings.PUBLIC_DEMO_MODE
        else None
    )

    published_count = (
        db.scalar(
            select(func.count(Review.id)).where(Review.is_published_example.is_(True))
        )
        or 0
    )
    active_reviews_count = (
        db.scalar(
            select(func.count(Review.id)).where(
                Review.status.in_([ReviewStatus.QUEUED, ReviewStatus.RUNNING])
            )
        )
        or 0
    )

    cutoff = datetime.now(UTC) - timedelta(hours=24)
    global_used = (
        db.scalar(
            select(func.count(PublicUsageEvent.id)).where(
                PublicUsageEvent.created_at >= cutoff
            )
        )
        or 0
    )
    visitor_used = 0
    if visitor_hash:
        visitor_used = (
            db.scalar(
                select(func.count(PublicUsageEvent.id)).where(
                    PublicUsageEvent.created_at >= cutoff,
                    PublicUsageEvent.visitor_session_hash == visitor_hash,
                )
            )
            or 0
        )

    ai_requests_used = (
        db.scalar(
            select(
                func.coalesce(func.sum(PublicUsageEvent.ai_requests_count), 0)
            ).where(PublicUsageEvent.created_at >= cutoff)
        )
        or 0
    )

    global_limit = settings.PUBLIC_MAX_REVIEWS_PER_DAY
    visitor_limit = settings.PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY
    ai_daily_limit = settings.PUBLIC_AI_MAX_REQUESTS_PER_DAY

    global_remaining = max(0, global_limit - global_used) if global_limit > 0 else None
    visitor_remaining = (
        max(0, visitor_limit - visitor_used) if visitor_limit > 0 else None
    )
    ai_remaining = (
        max(0, ai_daily_limit - int(ai_requests_used)) if ai_daily_limit > 0 else None
    )

    next_reset_at: datetime | None = None
    if (global_remaining == 0) or (visitor_remaining == 0):
        oldest_dt = db.scalar(
            select(func.min(PublicUsageEvent.created_at)).where(
                PublicUsageEvent.created_at >= cutoff
            )
        )
        normalized_oldest = _normalize_utc(oldest_dt)
        if normalized_oldest is not None:
            next_reset_at = normalized_oldest + timedelta(hours=24)

    has_gemini_key = bool(
        settings.GEMINI_API_KEY and settings.GEMINI_API_KEY.get_secret_value().strip()
    )
    allowed_models = settings.public_allowed_ai_models_list
    gh_cooldown_active, gh_reset_at, gh_retry_after = get_public_github_cooldown_state()

    if not settings.PUBLIC_DEMO_MODE:
        ai_available = has_gemini_key and bool(
            settings.GEMINI_MODEL and settings.GEMINI_MODEL.strip()
        )
        ai_mode = "ai_assisted" if ai_available else "static_only"
        submissions_available = True
    else:
        if not settings.PUBLIC_AI_ENABLED or not has_gemini_key or not allowed_models:
            ai_available = False
            ai_mode = "static_only"
        elif ai_daily_limit > 0 and int(ai_requests_used) >= ai_daily_limit:
            ai_available = False
            ai_mode = "quota_exhausted"
        else:
            ai_available = True
            ai_mode = "ai_assisted"

        submissions_available = settings.PUBLIC_SUBMISSIONS_ENABLED and (
            admin_auth
            or (
                not gh_cooldown_active
                and (global_remaining is None or global_remaining > 0)
                and (visitor_remaining is None or visitor_remaining > 0)
            )
        )

    return CapabilitiesOut(
        public_demo_mode=settings.PUBLIC_DEMO_MODE,
        public_submissions_enabled=settings.PUBLIC_SUBMISSIONS_ENABLED,
        public_submissions_available=submissions_available,
        published_examples_count=int(published_count),
        published_examples_available=published_count > 0,
        ai_review_available=ai_available,
        ai_review_mode=ai_mode,
        allowed_ai_models=allowed_models,
        authenticated_admin=admin_auth,
        admin_auth_configured=admin_configured,
        public_github_rate_limited=gh_cooldown_active
        if settings.PUBLIC_DEMO_MODE
        else False,
        public_github_retry_after_seconds=(
            gh_retry_after
            if (settings.PUBLIC_DEMO_MODE and gh_cooldown_active)
            else None
        ),
        public_github_reset_at=(
            gh_reset_at if (settings.PUBLIC_DEMO_MODE and gh_cooldown_active) else None
        ),
        limits=PublicLimitsOut(
            max_files=settings.PUBLIC_MAX_FILES,
            max_diff_bytes=settings.PUBLIC_MAX_DIFF_BYTES,
            global_daily_reviews_limit=global_limit,
            global_daily_reviews_remaining=global_remaining,
            visitor_daily_reviews_limit=visitor_limit,
            visitor_daily_reviews_remaining=visitor_remaining,
            max_concurrent_reviews=settings.PUBLIC_MAX_CONCURRENT_REVIEWS,
            active_reviews_count=int(active_reviews_count),
            ai_daily_requests_limit=ai_daily_limit,
            ai_daily_requests_remaining=ai_remaining,
            next_quota_reset_at=next_reset_at,
        ),
    )
