"""Pull request review management API endpoints."""

import logging
import re
import threading
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    Query,
    Request,
    Response,
)
from fastapi import (
    status as http_status,
)
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from app.api.auth import (
    CallerContext,
    ensure_review_access,
    issue_visitor_session,
    require_admin,
    resolve_caller,
    set_visitor_cookie,
)
from app.config import Settings, get_settings
from app.db.models import (
    Category,
    Finding,
    FindingStatus,
    PublicUsageEvent,
    Review,
    ReviewFile,
    ReviewStatus,
    Severity,
    Source,
)
from app.db.session import SessionLocal, get_db
from app.errors import AppError
from app.graph.nodes import GraphDependencies
from app.rate_limit import limiter
from app.schemas.common import Page
from app.schemas.review import (
    FindingOut,
    FindingsSummary,
    ReviewCreate,
    ReviewCreateResponse,
    ReviewFileOut,
    ReviewListItem,
    ReviewOut,
    ReviewPublicationUpdate,
)
from app.services.github_cooldown import (
    format_utc_reset,
    get_public_github_cooldown_state,
)
from app.services.review_runner import run_review
from app.services.url_parser import parse_pr_url

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/reviews", tags=["reviews"])

# Process-level mutex ensuring atomic rolling 24-hour limit checks across threads
_review_limit_lock = threading.Lock()


def _review_noun(count: int) -> str:
    """Return singular or plural noun for quota messages."""
    return "review" if count == 1 else "reviews"


def _compute_retry_after_seconds(oldest_created_at: datetime | None) -> int:
    """Calculate seconds until the oldest event exits the 24h rolling window."""
    if oldest_created_at is None:
        return 60
    normalized = (
        oldest_created_at.replace(tzinfo=UTC)
        if oldest_created_at.tzinfo is None
        else oldest_created_at.astimezone(UTC)
    )
    reset_at = normalized + timedelta(hours=24)
    delta = int((reset_at - datetime.now(UTC)).total_seconds()) + 1
    return max(1, delta)


@router.post(
    "",
    response_model=ReviewCreateResponse,
    status_code=http_status.HTTP_202_ACCEPTED,
)
@limiter.limit("5/minute")
def create_review(
    request: Request,
    response: Response,
    review_in: ReviewCreate,
    background_tasks: BackgroundTasks,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    caller: Annotated[CallerContext, Depends(resolve_caller)],
) -> ReviewCreateResponse:
    """Submit a GitHub Pull Request for asynchronous review.

    Validates the GitHub PR URL, enforces mode-appropriate quotas & concurrency,
    persists a queued Review record, schedules the LangGraph workflow, and returns 202.
    """
    is_public_visitor = settings.PUBLIC_DEMO_MODE and not caller.is_admin

    if is_public_visitor and not settings.PUBLIC_SUBMISSIONS_ENABLED:
        raise AppError(
            code="public_submissions_disabled",
            message=(
                "Public PR submissions are currently disabled on this demo instance."
            ),
            status_code=http_status.HTTP_403_FORBIDDEN,
        )

    # Reject new public submissions during an active GitHub rate-limit cooldown
    # BEFORE parsing/inserting any usage event or consuming visitor quota.
    if is_public_visitor:
        cooldown_active, reset_at, retry_secs = get_public_github_cooldown_state()
        if cooldown_active:
            reset_hint = (
                f"Please try again after {format_utc_reset(reset_at)}."
                if reset_at is not None
                else "Please try again later."
            )
            raise AppError(
                code="github_rate_limited",
                message=f"GitHub is temporarily limiting requests. {reset_hint}",
                status_code=http_status.HTTP_429_TOO_MANY_REQUESTS,
                headers={"Retry-After": str(retry_secs)},
            )

    # 1. Strictly validate and parse GitHub Pull Request URL
    parsed_pr = parse_pr_url(review_in.pr_url)

    new_visitor_token: str | None = None
    visitor_hash = caller.visitor_session_hash
    if is_public_visitor and not visitor_hash:
        new_visitor_token, visitor_hash = issue_visitor_session(settings)

    submission_scope = "public_visitor" if is_public_visitor else "private"
    initial_mode = (
        "static_only"
        if (is_public_visitor and not settings.PUBLIC_AI_ENABLED)
        else "ai_assisted"
    )

    # 2. Concurrency-safe rolling 24-hour limit checks & atomic insertion
    with _review_limit_lock:
        now = datetime.now(UTC)
        cutoff = now - timedelta(hours=24)

        if is_public_visitor:
            # 2a. Reject excessive pending/queued work
            running_count = (
                db.scalar(
                    select(func.count(Review.id)).where(
                        Review.status == ReviewStatus.RUNNING
                    )
                )
                or 0
            )
            queued_count = (
                db.scalar(
                    select(func.count(Review.id)).where(
                        Review.status == ReviewStatus.QUEUED
                    )
                )
                or 0
            )
            if (
                running_count >= settings.PUBLIC_MAX_CONCURRENT_REVIEWS
                and queued_count >= settings.PUBLIC_MAX_PENDING_REVIEWS
            ):
                raise AppError(
                    code="queue_full",
                    message=(
                        "A review is currently running and the pending queue is full. "
                        "Please wait a moment and try again."
                    ),
                    status_code=http_status.HTTP_429_TOO_MANY_REQUESTS,
                    headers={"Retry-After": "30"},
                )

            # 2b. Global public rolling 24h limit (immutable usage ledger)
            if settings.PUBLIC_MAX_REVIEWS_PER_DAY > 0:
                global_used = (
                    db.scalar(
                        select(func.count(PublicUsageEvent.id)).where(
                            PublicUsageEvent.created_at >= cutoff
                        )
                    )
                    or 0
                )
                if global_used >= settings.PUBLIC_MAX_REVIEWS_PER_DAY:
                    oldest_dt = db.scalar(
                        select(func.min(PublicUsageEvent.created_at)).where(
                            PublicUsageEvent.created_at >= cutoff
                        )
                    )
                    retry_secs = _compute_retry_after_seconds(oldest_dt)
                    raise AppError(
                        code="public_daily_limit_reached",
                        message=(
                            "Global public demo limit reached "
                            f"({settings.PUBLIC_MAX_REVIEWS_PER_DAY} "
                            f"{_review_noun(settings.PUBLIC_MAX_REVIEWS_PER_DAY)} "
                            "per 24 hours). Published example reviews remain "
                            "available to browse."
                        ),
                        status_code=http_status.HTTP_429_TOO_MANY_REQUESTS,
                        headers={"Retry-After": str(retry_secs)},
                    )

            # 2c. Visitor rolling 24h limit (immutable usage ledger)
            if settings.PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY > 0 and visitor_hash:
                visitor_used = (
                    db.scalar(
                        select(func.count(PublicUsageEvent.id)).where(
                            PublicUsageEvent.created_at >= cutoff,
                            PublicUsageEvent.visitor_session_hash == visitor_hash,
                        )
                    )
                    or 0
                )
                if visitor_used >= settings.PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY:
                    oldest_dt = db.scalar(
                        select(func.min(PublicUsageEvent.created_at)).where(
                            PublicUsageEvent.created_at >= cutoff,
                            PublicUsageEvent.visitor_session_hash == visitor_hash,
                        )
                    )
                    retry_secs = _compute_retry_after_seconds(oldest_dt)
                    visitor_limit = settings.PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY
                    visitor_noun = _review_noun(visitor_limit)
                    raise AppError(
                        code="visitor_daily_limit_reached",
                        message=(
                            "Your visitor session limit reached "
                            f"({visitor_limit} {visitor_noun} "
                            "per 24 hours). Please try again later."
                        ),
                        status_code=http_status.HTTP_429_TOO_MANY_REQUESTS,
                        headers={"Retry-After": str(retry_secs)},
                    )

            # 2d. IP rolling 24h limit (immutable usage ledger)
            if settings.PUBLIC_MAX_REVIEWS_PER_IP_PER_DAY > 0 and caller.ip_hash:
                ip_used = (
                    db.scalar(
                        select(func.count(PublicUsageEvent.id)).where(
                            PublicUsageEvent.created_at >= cutoff,
                            PublicUsageEvent.ip_hash == caller.ip_hash,
                        )
                    )
                    or 0
                )
                if ip_used >= settings.PUBLIC_MAX_REVIEWS_PER_IP_PER_DAY:
                    oldest_dt = db.scalar(
                        select(func.min(PublicUsageEvent.created_at)).where(
                            PublicUsageEvent.created_at >= cutoff,
                            PublicUsageEvent.ip_hash == caller.ip_hash,
                        )
                    )
                    retry_secs = _compute_retry_after_seconds(oldest_dt)
                    ip_limit = settings.PUBLIC_MAX_REVIEWS_PER_IP_PER_DAY
                    ip_noun = _review_noun(ip_limit)
                    raise AppError(
                        code="ip_daily_limit_reached",
                        message=(
                            "Daily network limit reached "
                            f"({ip_limit} {ip_noun} "
                            "per 24 hours). Please try again later."
                        ),
                        status_code=http_status.HTTP_429_TOO_MANY_REQUESTS,
                        headers={"Retry-After": str(retry_secs)},
                    )

        max_reviews = settings.MAX_REVIEWS_PER_DAY
        if max_reviews > 0:
            active_count = (
                db.scalar(
                    select(func.count(Review.id)).where(
                        Review.created_at >= cutoff,
                    )
                )
                or 0
            )
            if active_count >= max_reviews:
                oldest_rev_dt = db.scalar(
                    select(func.min(Review.created_at)).where(
                        Review.created_at >= cutoff
                    )
                )
                retry_secs = _compute_retry_after_seconds(oldest_rev_dt)
                logger.warning(
                    "Daily review limit reached: %d reviews in rolling 24h (limit=%d)",
                    active_count,
                    max_reviews,
                )
                raise AppError(
                    code="daily_limit_reached",
                    message=(
                        f"Daily review limit reached ({max_reviews} "
                        f"{_review_noun(max_reviews)} per "
                        "24 hours). Please try again later."
                    ),
                    status_code=http_status.HTTP_429_TOO_MANY_REQUESTS,
                    headers={"Retry-After": str(retry_secs)},
                )

        # Persist queued review record with ownership & scope metadata
        review_id = str(uuid.uuid4())
        new_review = Review(
            id=review_id,
            pr_url=parsed_pr.canonical_url,
            owner=parsed_pr.owner,
            repo=parsed_pr.repo,
            pr_number=parsed_pr.number,
            status=ReviewStatus.QUEUED,
            current_stage="queued",
            warnings=[],
            is_published_example=False,
            owner_session_hash=visitor_hash if is_public_visitor else None,
            submitted_ip_hash=caller.ip_hash if is_public_visitor else None,
            submission_scope=submission_scope,
            analysis_mode=initial_mode,
            ai_requests_count=0,
            created_at=now,
        )
        db.add(new_review)

        if is_public_visitor:
            db.add(
                PublicUsageEvent(
                    review_id=review_id,
                    visitor_session_hash=visitor_hash,
                    ip_hash=caller.ip_hash,
                    ai_requests_count=0,
                    ai_tokens_in=0,
                    ai_tokens_out=0,
                    created_at=now,
                )
            )

        db.commit()
        db.refresh(new_review)

    if new_visitor_token is not None:
        set_visitor_cookie(response, new_visitor_token, request, settings)

    # 3. Schedule background review execution with app's session factory
    session_factory = (
        getattr(request.app.state, "session_factory", SessionLocal)
        if hasattr(request, "app") and hasattr(request.app, "state")
        else SessionLocal
    )
    compiled_graph = (
        getattr(request.app.state, "compiled_graph", None)
        if hasattr(request, "app") and hasattr(request.app, "state")
        else None
    )
    background_tasks.add_task(
        run_review,
        review_id,
        deps=GraphDependencies(
            session_factory=session_factory,
            submission_scope=submission_scope,
            app_config=settings,
        ),
        compiled_app=compiled_graph,
    )

    logger.info(
        "Created queued review [%s] (%s) for %s/%s#%d (%s)",
        review_id,
        submission_scope,
        parsed_pr.owner,
        parsed_pr.repo,
        parsed_pr.number,
        parsed_pr.canonical_url,
    )
    return ReviewCreateResponse(id=review_id, status=ReviewStatus.QUEUED)


def _get_findings_summaries(
    db: Session, review_ids: list[str]
) -> dict[str, FindingsSummary]:
    """Efficiently calculate finding summaries for a collection of review IDs."""
    if not review_ids:
        return {}

    summaries: dict[str, FindingsSummary] = {
        rid: FindingsSummary() for rid in review_ids
    }

    counts_query = (
        select(Finding.review_id, Finding.severity, func.count())
        .where(Finding.review_id.in_(review_ids))
        .group_by(Finding.review_id, Finding.severity)
    )
    rows = db.execute(counts_query).all()

    for rev_id, sev, count in rows:
        if rev_id not in summaries:
            continue
        summary = summaries[rev_id]
        sev_val = sev.value if hasattr(sev, "value") else str(sev).lower()
        if sev_val == "critical":
            summary.critical += count
        elif sev_val == "high":
            summary.high += count
        elif sev_val == "medium":
            summary.medium += count
        elif sev_val == "low":
            summary.low += count
        summary.total += count

    return summaries


def _get_single_findings_summary(db: Session, review_id: str) -> FindingsSummary:
    """Calculate findings summary for a single review record."""
    summary = FindingsSummary()
    counts_query = (
        select(Finding.severity, func.count())
        .where(Finding.review_id == review_id)
        .group_by(Finding.severity)
    )
    rows = db.execute(counts_query).all()
    for sev, count in rows:
        sev_val = sev.value if hasattr(sev, "value") else str(sev).lower()
        if sev_val == "critical":
            summary.critical += count
        elif sev_val == "high":
            summary.high += count
        elif sev_val == "medium":
            summary.medium += count
        elif sev_val == "low":
            summary.low += count
        summary.total += count
    return summary


@router.get(
    "", response_model=Page[ReviewListItem], status_code=http_status.HTTP_200_OK
)
def list_reviews(
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    caller: Annotated[CallerContext, Depends(resolve_caller)],
    review_status: Annotated[
        ReviewStatus | None,
        Query(alias="status", description="Filter by review status"),
    ] = None,
    owner: Annotated[
        str | None, Query(description="Filter by repository owner")
    ] = None,
    repo: Annotated[str | None, Query(description="Filter by repository name")] = None,
    scope: Annotated[
        str | None,
        Query(
            pattern="^(all|examples|mine)$",
            description="Visibility filter: all, examples, or mine",
        ),
    ] = None,
    page: Annotated[int, Query(ge=1, description="Page number")] = 1,
    page_size: Annotated[int, Query(ge=1, le=100, description="Items per page")] = 20,
) -> Page[ReviewListItem]:
    """Retrieve authorized reviews with finding summaries, ordered newest first."""
    base_query = select(Review)
    count_query = select(func.count()).select_from(Review)

    is_public_visitor = settings.PUBLIC_DEMO_MODE and not caller.is_admin
    if is_public_visitor:
        if scope == "examples":
            visibility_clause = Review.is_published_example.is_(True)
        elif scope == "mine":
            if caller.visitor_session_hash:
                visibility_clause = (
                    Review.owner_session_hash == caller.visitor_session_hash
                )
            else:
                visibility_clause = Review.id == ""  # Empty match
        else:
            if caller.visitor_session_hash:
                visibility_clause = or_(
                    Review.is_published_example.is_(True),
                    Review.owner_session_hash == caller.visitor_session_hash,
                )
            else:
                visibility_clause = Review.is_published_example.is_(True)

        base_query = base_query.where(visibility_clause)
        count_query = count_query.where(visibility_clause)
    elif scope == "examples":
        base_query = base_query.where(Review.is_published_example.is_(True))
        count_query = count_query.where(Review.is_published_example.is_(True))
    elif scope == "mine" and caller.visitor_session_hash:
        base_query = base_query.where(
            Review.owner_session_hash == caller.visitor_session_hash
        )
        count_query = count_query.where(
            Review.owner_session_hash == caller.visitor_session_hash
        )

    if review_status is not None:
        base_query = base_query.where(Review.status == review_status)
        count_query = count_query.where(Review.status == review_status)
    if owner is not None:
        base_query = base_query.where(Review.owner == owner)
        count_query = count_query.where(Review.owner == owner)
    if repo is not None:
        base_query = base_query.where(Review.repo == repo)
        count_query = count_query.where(Review.repo == repo)

    total = db.scalar(count_query) or 0
    offset = (page - 1) * page_size
    records = db.scalars(
        base_query.order_by(Review.created_at.desc()).offset(offset).limit(page_size)
    ).all()

    rev_ids = [r.id for r in records]
    summaries = _get_findings_summaries(db, rev_ids)

    items: list[ReviewListItem] = []
    for r in records:
        item = ReviewListItem.model_validate(r)
        item.findings_summary = summaries.get(r.id, FindingsSummary())
        items.append(item)

    return Page[ReviewListItem](
        items=items,
        total=total,
        page=page,
        page_size=page_size,
    )


_ENV_ADVICE_RE = re.compile(
    r"(GITHUB_TOKEN|PUBLIC_GITHUB_READ_TOKEN|Configure a valid|environment)",
    re.IGNORECASE,
)
_UTC_RESET_RE = re.compile(
    r"(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?\s*UTC)",
    re.IGNORECASE,
)


def _sanitize_review_output_for_caller(
    out: ReviewOut,
    caller: CallerContext,
    settings: Settings,
) -> ReviewOut:
    """Redact operator configuration advice from public visitor review responses.

    Leaves the persisted database record untouched and preserves sanitized
    diagnostics for authenticated administrators.
    """
    if not settings.PUBLIC_DEMO_MODE or caller.is_admin:
        return out

    raw_msg = out.error_message or ""
    if out.error_code == "github_rate_limited":
        now = datetime.now(UTC)
        match = _UTC_RESET_RE.search(raw_msg)
        if match:
            normalized = (
                match.group(1)
                .replace(" UTC", "+00:00")
                .replace(" utc", "+00:00")
                .replace(" ", "T")
            )
            try:
                reset_dt = datetime.fromisoformat(normalized)
                if reset_dt.tzinfo is None:
                    reset_dt = reset_dt.replace(tzinfo=UTC)
                else:
                    reset_dt = reset_dt.astimezone(UTC)
                if reset_dt > now:
                    out.error_message = (
                        "GitHub is temporarily limiting requests. "
                        f"Please try again after {format_utc_reset(reset_dt)}."
                    )
                else:
                    out.error_message = (
                        "GitHub is temporarily limiting requests. "
                        "Please try again later."
                    )
            except ValueError:
                out.error_message = (
                    "GitHub is temporarily limiting requests. Please try again later."
                )
        else:
            out.error_message = (
                "GitHub is temporarily limiting requests. Please try again later."
            )
    elif out.error_code == "github_auth_failed" or _ENV_ADVICE_RE.search(raw_msg):
        out.error_message = "GitHub is temporarily unavailable. Please try again later."

    if out.warnings:
        out.warnings = [
            "Automated check completed with partial coverage."
            if _ENV_ADVICE_RE.search(w)
            else w
            for w in out.warnings
        ]

    return out


@router.get("/{id}", response_model=ReviewOut, status_code=http_status.HTTP_200_OK)
def get_review(
    id: str,
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    caller: Annotated[CallerContext, Depends(resolve_caller)],
) -> ReviewOut:
    """Retrieve details of a single review by UUID, including findings summary."""
    review = db.scalar(select(Review).where(Review.id == id))
    if review is None:
        raise AppError(
            code="review_not_found",
            message=f"Review '{id}' not found.",
            status_code=http_status.HTTP_404_NOT_FOUND,
        )
    ensure_review_access(review, caller)
    f_summary = _get_single_findings_summary(db, id)
    out = ReviewOut.model_validate(review)
    out.findings_summary = f_summary
    return _sanitize_review_output_for_caller(out, caller, settings)


@router.get(
    "/{id}/findings",
    response_model=Page[FindingOut],
    status_code=http_status.HTTP_200_OK,
)
def list_review_findings(
    id: str,
    db: Annotated[Session, Depends(get_db)],
    caller: Annotated[CallerContext, Depends(resolve_caller)],
    severity: Annotated[
        list[Severity] | None, Query(description="Filter by severity")
    ] = None,
    category: Annotated[
        Category | None, Query(description="Filter by category")
    ] = None,
    source: Annotated[Source | None, Query(description="Filter by source")] = None,
    finding_status: Annotated[
        FindingStatus | None,
        Query(alias="status", description="Filter by status"),
    ] = None,
    file_path: Annotated[str | None, Query(description="Filter by file path")] = None,
    min_confidence: Annotated[
        float | None, Query(ge=0.0, le=1.0, description="Minimum confidence")
    ] = None,
    sort_by: Annotated[
        str,
        Query(
            pattern="^(severity|confidence|file)$",
            description="Sort by field",
        ),
    ] = "severity",
    sort_order: Annotated[
        str | None,
        Query(pattern="^(asc|desc)$", description="Sort order"),
    ] = None,
    page: Annotated[int, Query(ge=1, description="Page number")] = 1,
    page_size: Annotated[int, Query(ge=1, le=100, description="Items per page")] = 50,
) -> Page[FindingOut]:
    """Retrieve validated findings with multi-attribute filtering and sorting."""
    review = db.scalar(select(Review).where(Review.id == id))
    if review is None:
        raise AppError(
            code="review_not_found",
            message=f"Review '{id}' not found.",
            status_code=http_status.HTTP_404_NOT_FOUND,
        )
    ensure_review_access(review, caller)

    base_query = select(Finding).where(Finding.review_id == id)
    count_query = (
        select(func.count()).select_from(Finding).where(Finding.review_id == id)
    )

    if severity:
        base_query = base_query.where(Finding.severity.in_(severity))
        count_query = count_query.where(Finding.severity.in_(severity))
    if category is not None:
        base_query = base_query.where(Finding.category == category)
        count_query = count_query.where(Finding.category == category)
    if source is not None:
        base_query = base_query.where(Finding.source == source)
        count_query = count_query.where(Finding.source == source)
    if finding_status is not None:
        base_query = base_query.where(Finding.status == finding_status)
        count_query = count_query.where(Finding.status == finding_status)
    if file_path is not None:
        base_query = base_query.where(Finding.file_path == file_path)
        count_query = count_query.where(Finding.file_path == file_path)
    if min_confidence is not None:
        base_query = base_query.where(Finding.confidence >= min_confidence)
        count_query = count_query.where(Finding.confidence >= min_confidence)

    total = db.scalar(count_query) or 0

    if sort_order is None:
        effective_order = "desc" if sort_by in ("severity", "confidence") else "asc"
    else:
        effective_order = sort_order

    # Sorting
    if sort_by == "severity":
        sev_rank = case(
            (Finding.severity == Severity.CRITICAL, 0),
            (Finding.severity == Severity.HIGH, 1),
            (Finding.severity == Severity.MEDIUM, 2),
            (Finding.severity == Severity.LOW, 3),
            else_=4,
        )
        if effective_order == "desc":
            base_query = base_query.order_by(
                sev_rank.asc(), Finding.confidence.desc(), Finding.id.asc()
            )
        else:
            base_query = base_query.order_by(
                sev_rank.desc(), Finding.confidence.asc(), Finding.id.asc()
            )
    elif sort_by == "confidence":
        order_col = (
            Finding.confidence.desc()
            if effective_order == "desc"
            else Finding.confidence.asc()
        )
        base_query = base_query.order_by(order_col, Finding.id.asc())
    elif sort_by == "file":
        order_col = (
            Finding.file_path.asc()
            if effective_order == "asc"
            else Finding.file_path.desc()
        )
        base_query = base_query.order_by(
            order_col, Finding.line_start.asc(), Finding.id.asc()
        )
    else:
        base_query = base_query.order_by(Finding.id.asc())

    offset = (page - 1) * page_size
    records = db.scalars(base_query.offset(offset).limit(page_size)).all()
    items = [FindingOut.model_validate(f) for f in records]

    return Page[FindingOut](
        items=items,
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get(
    "/{id}/files",
    response_model=Page[ReviewFileOut],
    status_code=http_status.HTTP_200_OK,
)
def list_review_files(
    id: str,
    db: Annotated[Session, Depends(get_db)],
    caller: Annotated[CallerContext, Depends(resolve_caller)],
    include_skipped: Annotated[bool, Query(description="Include skipped files")] = True,
    page: Annotated[int, Query(ge=1, description="Page number")] = 1,
    page_size: Annotated[int, Query(ge=1, le=100, description="Items per page")] = 50,
) -> Page[ReviewFileOut]:
    """Retrieve paginated list of touched files with findings counts."""
    review = db.scalar(select(Review).where(Review.id == id))
    if review is None:
        raise AppError(
            code="review_not_found",
            message=f"Review '{id}' not found.",
            status_code=http_status.HTTP_404_NOT_FOUND,
        )
    ensure_review_access(review, caller)

    base_query = select(ReviewFile).where(ReviewFile.review_id == id)
    count_query = (
        select(func.count()).select_from(ReviewFile).where(ReviewFile.review_id == id)
    )

    if not include_skipped:
        base_query = base_query.where(ReviewFile.skipped_reason.is_(None))
        count_query = count_query.where(ReviewFile.skipped_reason.is_(None))

    total = db.scalar(count_query) or 0
    offset = (page - 1) * page_size
    records = db.scalars(
        base_query.order_by(ReviewFile.id.asc()).offset(offset).limit(page_size)
    ).all()

    # Pre-calculate findings count per file path
    counts_query = (
        select(Finding.file_path, func.count())
        .where(Finding.review_id == id)
        .group_by(Finding.file_path)
    )
    findings_per_file = dict(db.execute(counts_query).all())

    items: list[ReviewFileOut] = []
    for f in records:
        out = ReviewFileOut.model_validate(f)
        out.findings_count = findings_per_file.get(f.path, 0)
        items.append(out)

    return Page[ReviewFileOut](
        items=items,
        total=total,
        page=page,
        page_size=page_size,
    )


@router.patch(
    "/{id}/publication",
    response_model=ReviewOut,
    status_code=http_status.HTTP_200_OK,
)
def update_review_publication(
    id: str,
    publication_in: ReviewPublicationUpdate,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[None, Depends(require_admin)],
) -> ReviewOut:
    """Publish or unpublish a review as a curated public example (admin-only)."""
    review = db.scalar(select(Review).where(Review.id == id))
    if review is None:
        raise AppError(
            code="review_not_found",
            message=f"Review '{id}' not found.",
            status_code=http_status.HTTP_404_NOT_FOUND,
        )

    if publication_in.is_published_example:
        if not publication_in.verified_safe_for_public:
            raise AppError(
                code="verification_required",
                message=(
                    "Publishing a public example requires deliberate verification "
                    "that its content is safe for public display."
                ),
                status_code=http_status.HTTP_422_UNPROCESSABLE_CONTENT,
            )
        if review.status != ReviewStatus.COMPLETED:
            raise AppError(
                code="review_not_completed",
                message="Only completed reviews may be published as public examples.",
                status_code=http_status.HTTP_422_UNPROCESSABLE_CONTENT,
            )
        review.is_published_example = True
        review.published_at = datetime.now(UTC)
    else:
        review.is_published_example = False
        review.published_at = None

    db.commit()
    db.refresh(review)
    f_summary = _get_single_findings_summary(db, id)
    out = ReviewOut.model_validate(review)
    out.findings_summary = f_summary
    logger.info(
        "Updated review [%s] public example status to %s.",
        id,
        review.is_published_example,
    )
    return out


@router.delete(
    "/{id}",
    status_code=http_status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
def delete_review(
    id: str,
    db: Annotated[Session, Depends(get_db)],
    _: Annotated[None, Depends(require_admin)],
) -> Response:
    """Delete a review and cascade delete associated files and findings."""
    review = db.scalar(select(Review).where(Review.id == id))
    if review is None:
        raise AppError(
            code="review_not_found",
            message=f"Review '{id}' not found.",
            status_code=http_status.HTTP_404_NOT_FOUND,
        )

    db.delete(review)
    db.commit()
    logger.info("Deleted review [%s] and cascaded children.", id)
    return Response(status_code=http_status.HTTP_204_NO_CONTENT)
