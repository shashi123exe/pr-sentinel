"""Regression tests for public GitHub credential isolation and rate-limit handling."""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import Settings, get_settings
from app.db.base import Base
from app.db.models import PublicUsageEvent, Review, ReviewStatus
from app.db.session import get_db
from app.errors import AppError
from app.graph.nodes import (
    GraphDependencies,
    fetch_pr,
    retrieve_context,
    static_analysis,
)
from app.main import create_app
from app.schemas.github import PRMetadata
from app.services.github_client import GitHubClient
from app.services.github_cooldown import (
    clear_public_github_cooldown,
    compute_retry_after_seconds,
    format_utc_reset,
    get_public_github_cooldown_state,
    parse_rate_limit_reset,
    parse_ratelimit_reset_header,
    parse_retry_after_header,
    record_public_github_rate_limit,
)
from app.services.url_parser import parse_pr_url


@pytest.fixture(autouse=True)
def _reset_cooldown() -> None:
    clear_public_github_cooldown()
    yield
    clear_public_github_cooldown()


def _make_pr_payload(
    *,
    base_repo: object = None,
    head_repo: object = None,
    use_default_base: bool = True,
    use_default_head: bool = True,
) -> dict:
    b = (
        {"name": "repo", "private": False, "visibility": "public"}
        if use_default_base
        else base_repo
    )
    h = (
        {"name": "fork-repo", "private": False, "visibility": "public"}
        if use_default_head
        else head_repo
    )
    return {
        "title": "Sample PR",
        "user": {"login": "octocat"},
        "base": {"sha": "aaa111", "ref": "main", "repo": b},
        "head": {"sha": "bbb222", "ref": "feature", "repo": h},
        "state": "open",
        "additions": 5,
        "deletions": 1,
        "changed_files": 1,
        "html_url": "https://github.com/octocat/repo/pull/1",
        "merged": False,
    }


def _make_test_client(settings: Settings) -> tuple[TestClient, sessionmaker]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    app = create_app()

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: settings
    app.state.session_factory = TestingSessionLocal
    return TestClient(app), TestingSessionLocal


# ==============================================================================
# 1. Strict Public Visibility Matrix
# ==============================================================================


def test_pr_metadata_default_is_unknown() -> None:
    meta = PRMetadata(
        title="t",
        author="a",
        base_sha="1",
        head_sha="2",
        base_ref="main",
        head_ref="feat",
        state="open",
        html_url="https://github.com/o/r/pull/1",
    )
    assert meta.is_private is None


@pytest.mark.parametrize(
    ("base_repo", "head_repo", "expected"),
    [
        # Legitimate public fork PR
        (
            {"private": False, "visibility": "public"},
            {"private": False, "visibility": "public"},
            False,
        ),
        # Explicit public without optional visibility key
        ({"private": False}, {"private": False}, False),
        # Missing / empty / malformed head repo -> fail closed (None)
        ({"private": False, "visibility": "public"}, None, None),
        ({"private": False, "visibility": "public"}, {}, None),
        ({"private": False, "visibility": "public"}, "not-a-dict", None),
        # Missing base repo
        (None, {"private": False, "visibility": "public"}, None),
        # Non-boolean private flags
        ({"private": 0}, {"private": False}, None),
        ({"private": "false"}, {"private": False}, None),
        # Private / internal / contradictory
        ({"private": True, "visibility": "private"}, {"private": False}, True),
        ({"private": False}, {"private": True}, True),
        ({"private": False, "visibility": "internal"}, {"private": False}, None),
        ({"private": False, "visibility": "private"}, {"private": False}, None),
        ({"private": True, "visibility": "public"}, {"private": False}, None),
        ({"private": False, "visibility": "unknown"}, {"private": False}, None),
    ],
)
def test_strict_visibility_matrix(
    base_repo: object, head_repo: object, expected: bool | None
) -> None:
    payload = _make_pr_payload(
        base_repo=base_repo,
        head_repo=head_repo,
        use_default_base=False,
        use_default_head=False,
    )
    assert PRMetadata.from_github_api(payload).is_private is expected


@pytest.mark.asyncio
async def test_public_snapshot_rejects_missing_head_repo_before_files() -> None:
    called_paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        called_paths.append(request.url.path)
        return httpx.Response(
            200,
            json=_make_pr_payload(head_repo=None, use_default_head=False),
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(
        transport=transport, base_url="https://api.github.com"
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=True, retry_attempts=0)
        parsed = parse_pr_url("https://github.com/octocat/repo/pull/1")
        with pytest.raises(AppError) as exc_info:
            await gh.fetch_pr_snapshot(parsed, require_public=True)

    assert exc_info.value.code == "private_repo_not_allowed"
    assert called_paths == ["/repos/octocat/repo/pulls/1"]


# ==============================================================================
# 2. No Unsafe TypeError Fallback in fetch_pr
# ==============================================================================


@pytest.mark.asyncio
async def test_fetch_pr_does_not_retry_on_type_error() -> None:
    calls = 0

    class BrokenClient:
        async def fetch_pr_snapshot(self, parsed, settings=None, require_public=False):
            nonlocal calls
            calls += 1
            raise TypeError("unexpected internal type error")

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    deps = GraphDependencies(
        session_factory=TestingSessionLocal,
        github_client=BrokenClient(),  # type: ignore[arg-type]
        submission_scope="public_visitor",
        app_config=Settings(PUBLIC_DEMO_MODE=True),
    )
    result = await fetch_pr(
        {
            "review_id": "rev-typeerror",
            "pr_url": "https://github.com/octocat/repo/pull/1",
            "submission_scope": "public_visitor",
        },
        deps,
    )
    assert calls == 1
    assert result["failed"] is True
    assert result["errors"][0]["code"] == "fetch_pr_failed"


# ==============================================================================
# 3. Credential Isolation & Scope Transitions
# ==============================================================================


def test_identical_github_tokens_rejected_without_leaking_secret() -> None:
    secret = "ghp_identical_secret_value_99999"
    with pytest.raises(ValueError) as exc_info:
        Settings(
            GITHUB_TOKEN=SecretStr(f"  {secret}  "),
            PUBLIC_GITHUB_READ_TOKEN=SecretStr(secret),
        )
    assert secret not in str(exc_info.value)
    assert "distinct" in str(exc_info.value).lower()


def test_graph_deps_separates_public_and_private_managed_clients() -> None:
    cfg = Settings(
        GITHUB_TOKEN=SecretStr("ghp_admin_only_11111"),
        PUBLIC_GITHUB_READ_TOKEN=SecretStr("github_pat_public_22222"),
    )
    deps = GraphDependencies(submission_scope="private", app_config=cfg)
    priv_client = deps.get_github_client(public_only=False)
    pub_client = deps.get_github_client(public_only=True)

    assert priv_client is not pub_client
    assert priv_client._public_mode is False
    assert pub_client._public_mode is True
    assert priv_client._client.headers.get("Authorization") == (
        "Bearer ghp_admin_only_11111"
    )
    assert pub_client._client.headers.get("Authorization") == (
        "Bearer github_pat_public_22222"
    )


def test_public_client_stays_anonymous_when_public_token_missing() -> None:
    cfg = Settings(
        GITHUB_TOKEN=SecretStr("ghp_admin_only_11111"),
        PUBLIC_GITHUB_READ_TOKEN=None,
    )
    deps = GraphDependencies(submission_scope="public_visitor", app_config=cfg)
    pub_client = deps.get_github_client(public_only=True)
    assert "Authorization" not in pub_client._client.headers


# ==============================================================================
# 4. Rate-Limit Calculation Matrix & Queued Job Cooldown
# ==============================================================================


def test_rate_limit_header_matrix() -> None:
    now = datetime(2027, 1, 2, 10, 0, 0, tzinfo=UTC)
    reset_314 = now + timedelta(seconds=314)
    reset_314_epoch = str(int(reset_314.timestamp()))

    # Negative Retry-After with remaining=0 and reset=+314s -> +314s
    assert (
        parse_rate_limit_reset("-1", reset_314_epoch, remaining_header="0", now=now)
        == reset_314
    )
    # Shorter Retry-After: 20 with remaining=0 and reset=+314s -> +314s
    assert (
        parse_rate_limit_reset("20", reset_314_epoch, remaining_header="0", now=now)
        == reset_314
    )
    # Expired HTTP-date Retry-After with remaining=0 and reset=+314s -> +314s
    expired_date = "Sat, 02 Jan 2027 09:55:00 GMT"
    assert (
        parse_rate_limit_reset(
            expired_date, reset_314_epoch, remaining_header="0", now=now
        )
        == reset_314
    )
    # Malformed Retry-After with valid reset -> +314s
    assert (
        parse_rate_limit_reset(
            "garbage", reset_314_epoch, remaining_header="0", now=now
        )
        == reset_314
    )
    # Secondary limit (remaining > 0): honors Retry-After, ignores primary reset
    assert parse_rate_limit_reset(
        "45", reset_314_epoch, remaining_header="50", now=now
    ) == now + timedelta(seconds=45)
    assert (
        parse_rate_limit_reset(None, reset_314_epoch, remaining_header="50", now=now)
        is None
    )
    # Wait > 3600s is honored (not truncated at 3600s)
    assert parse_retry_after_header("7200", now=now) == now + timedelta(seconds=7200)
    # Malformed/past helpers
    assert parse_ratelimit_reset_header("bad", now=now) is None
    assert (
        parse_ratelimit_reset_header(
            str(int((now - timedelta(seconds=5)).timestamp())), now=now
        )
        is None
    )
    # Ceiling seconds calculation
    assert compute_retry_after_seconds(now + timedelta(milliseconds=200), now=now) == 1
    assert (
        compute_retry_after_seconds(
            now + timedelta(seconds=60, milliseconds=100), now=now
        )
        == 61
    )
    # Format UTC rounds up to next minute so never early
    assert format_utc_reset(datetime(2027, 1, 2, 10, 5, 1, tzinfo=UTC)) == (
        "2027-01-02 10:06 UTC"
    )


@pytest.mark.asyncio
async def test_queued_public_stages_short_circuit_during_active_cooldown() -> None:
    record_public_github_rate_limit(datetime.now(UTC) + timedelta(minutes=5))
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    class FailIfCalledClient:
        async def fetch_pr_snapshot(self, *args, **kwargs):
            raise AssertionError("Should not call GitHub during active cooldown")

        async def get_file_content(self, *args, **kwargs):
            raise AssertionError("Should not call GitHub during active cooldown")

    deps = GraphDependencies(
        session_factory=TestingSessionLocal,
        github_client=FailIfCalledClient(),  # type: ignore[arg-type]
        submission_scope="public_visitor",
        app_config=Settings(PUBLIC_DEMO_MODE=True),
    )

    r_fetch = await fetch_pr(
        {
            "review_id": "rev-q",
            "pr_url": "https://github.com/octocat/repo/pull/1",
            "submission_scope": "public_visitor",
        },
        deps,
    )
    assert r_fetch["failed"] is True
    assert r_fetch["errors"][0]["code"] == "github_rate_limited"

    r_static = await static_analysis(
        {
            "review_id": "rev-q",
            "submission_scope": "public_visitor",
            "processed_files": [
                {
                    "path": "a.py",
                    "status": "modified",
                    "additions": 1,
                    "deletions": 0,
                    "language": "python",
                    "hunks": [],
                }
            ],
        },
        deps,
    )
    assert r_static["failed"] is True
    assert r_static["errors"][0]["code"] == "github_rate_limited"

    r_ctx = await retrieve_context(
        {
            "review_id": "rev-q",
            "submission_scope": "public_visitor",
            "processed_files": [],
        },
        deps,
    )
    assert r_ctx["failed"] is True
    assert r_ctx["errors"][0]["code"] == "github_rate_limited"


# ==============================================================================
# 5. Cooldown API Behavior & Public Error Sanitization
# ==============================================================================


def test_public_cooldown_blocks_submissions_without_quota_and_recovers() -> None:
    settings = Settings(
        PUBLIC_DEMO_MODE=True,
        PUBLIC_SUBMISSIONS_ENABLED=True,
        PUBLIC_AI_ENABLED=False,
        APP_ACCESS_TOKEN=SecretStr("admin-secret-token"),
        PUBLIC_MAX_REVIEWS_PER_DAY=5,
        PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY=2,
        DATABASE_URL="sqlite://",
    )
    client, session_factory = _make_test_client(settings)

    future = datetime.now(UTC) + timedelta(minutes=5)
    record_public_github_rate_limit(future)

    cap_data = client.get("/api/capabilities").json()
    assert cap_data["public_github_rate_limited"] is True
    assert cap_data["public_submissions_available"] is False

    admin_cap = client.get(
        "/api/capabilities", headers={"X-Access-Token": "admin-secret-token"}
    ).json()
    assert admin_cap["public_submissions_available"] is True

    submit_resp = client.post(
        "/api/reviews",
        json={"pr_url": "https://github.com/octocat/hello-world/pull/1"},
    )
    assert submit_resp.status_code == 429
    assert submit_resp.json()["error"]["code"] == "github_rate_limited"
    assert "GITHUB_TOKEN" not in submit_resp.json()["error"]["message"]
    assert int(submit_resp.headers["Retry-After"]) >= 1

    with session_factory() as db:
        assert db.scalar(select(func.count(Review.id))) == 0
        assert db.scalar(select(func.count(PublicUsageEvent.id))) == 0

    with patch("app.api.reviews.run_review"):
        admin_submit = client.post(
            "/api/reviews",
            json={"pr_url": "https://github.com/octocat/hello-world/pull/1"},
            headers={"X-Access-Token": "admin-secret-token"},
        )
    assert admin_submit.status_code == 202

    expired, _, _ = get_public_github_cooldown_state(now=future + timedelta(seconds=1))
    assert expired is False
    assert (
        client.get("/api/capabilities").json()["public_submissions_available"] is True
    )


def test_get_review_sanitizes_legacy_errors_for_visitors_only() -> None:
    settings = Settings(
        PUBLIC_DEMO_MODE=True,
        APP_ACCESS_TOKEN=SecretStr("admin-secret-token"),
        DATABASE_URL="sqlite://",
    )
    client, session_factory = _make_test_client(settings)

    legacy_msg = (
        "GitHub API rate limit exceeded. Resets at 2020-01-01 00:00:00 UTC. "
        "Configure a valid GITHUB_TOKEN in your environment to increase rate limits."
    )
    with session_factory() as db:
        db.add(
            Review(
                id="rev-legacy",
                pr_url="https://github.com/octocat/hello-world/pull/1",
                owner="octocat",
                repo="hello-world",
                pr_number=1,
                pr_title="Legacy rate-limited PR",
                pr_author="octocat",
                status=ReviewStatus.FAILED,
                current_stage="fetch_pr",
                error_code="github_rate_limited",
                error_message=legacy_msg,
                warnings=["Check PUBLIC_GITHUB_READ_TOKEN configuration"],
                is_published_example=True,
                submission_scope="public_visitor",
                analysis_mode="static_only",
            )
        )
        db.commit()

    # Public visitor gets sanitized message without past timestamp or token advice
    visitor_data = client.get("/api/reviews/rev-legacy").json()
    assert visitor_data["error_message"] == (
        "GitHub is temporarily limiting requests. Please try again later."
    )
    assert "GITHUB_TOKEN" not in visitor_data["error_message"]
    assert "PUBLIC_GITHUB_READ_TOKEN" not in " ".join(visitor_data["warnings"])

    # Admin still sees the stored diagnostic message
    admin_data = client.get(
        "/api/reviews/rev-legacy",
        headers={"X-Access-Token": "admin-secret-token"},
    ).json()
    assert "GITHUB_TOKEN" in admin_data["error_message"]

    # Stored database record remains untouched
    with session_factory() as db:
        stored = db.scalar(select(Review).where(Review.id == "rev-legacy"))
        assert stored is not None
        assert stored.error_message == legacy_msg


# ==============================================================================
# 6. Step 6E.3: Env-Var Credential Redaction, No Cooldown Self-Extension,
#    Visibility Null Fail-Closed, and Restored Direct HTTP Error Tests
# ==============================================================================


def test_settings_env_var_validation_hides_raw_secrets(monkeypatch) -> None:
    dummy_tok = "ghp_DUMMY_ENV_SECRET_TOKEN_123456"
    dummy_other = "AIzaDUMMY_GEMINI_SECRET_654321"
    monkeypatch.setenv("GITHUB_TOKEN", dummy_tok)
    monkeypatch.setenv("PUBLIC_GITHUB_READ_TOKEN", dummy_tok)
    monkeypatch.setenv("GEMINI_API_KEY", dummy_other)

    with pytest.raises(ValueError) as exc_info:
        Settings(_env_file=None)

    assert dummy_tok not in str(exc_info.value)
    assert dummy_tok not in repr(exc_info.value)
    assert dummy_other not in str(exc_info.value)
    assert dummy_other not in repr(exc_info.value)

    # Identical tokens with surrounding whitespace
    monkeypatch.setenv("PUBLIC_GITHUB_READ_TOKEN", f"  {dummy_tok}  ")
    with pytest.raises(ValueError) as exc_info_ws:
        Settings(_env_file=None)
    assert dummy_tok not in str(exc_info_ws.value)
    assert dummy_tok not in repr(exc_info_ws.value)

    # Distinct tokens succeed
    monkeypatch.setenv("PUBLIC_GITHUB_READ_TOKEN", "github_pat_DUMMY_DISTINCT_999")
    cfg_ok = Settings(_env_file=None)
    assert cfg_ok.PUBLIC_GITHUB_READ_TOKEN is not None

    # Missing optional public token succeeds
    monkeypatch.delenv("PUBLIC_GITHUB_READ_TOKEN", raising=False)
    cfg_missing = Settings(_env_file=None)
    assert cfg_missing.PUBLIC_GITHUB_READ_TOKEN is None

    # Invalid unrelated field with dummy secrets present hides raw inputs
    monkeypatch.setenv("PUBLIC_MAX_FILES", "not-an-int")
    with pytest.raises(ValueError) as exc_info_bad:
        Settings(_env_file=None)
    assert dummy_tok not in str(exc_info_bad.value)
    assert dummy_other not in str(exc_info_bad.value)
    assert "not-an-int" not in repr(exc_info_bad.value)


def test_explicit_null_visibility_fails_closed() -> None:
    payload = _make_pr_payload(
        base_repo={"private": False, "visibility": None},
        head_repo={"private": False, "visibility": "public"},
        use_default_base=False,
        use_default_head=False,
    )
    assert PRMetadata.from_github_api(payload).is_private is None

    payload_head = _make_pr_payload(
        base_repo={"private": False, "visibility": "public"},
        head_repo={"private": False, "visibility": None},
        use_default_base=False,
        use_default_head=False,
    )
    assert PRMetadata.from_github_api(payload_head).is_private is None


@pytest.mark.asyncio
async def test_locally_blocked_queued_jobs_do_not_extend_cooldown() -> None:
    now = datetime.now(UTC)
    original_deadline = now + timedelta(seconds=10)
    record_public_github_rate_limit(original_deadline, now=now)

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    class FailIfCalledClient:
        async def fetch_pr_snapshot(self, *args, **kwargs):
            raise AssertionError("Must not call GitHub during active cooldown")

    deps = GraphDependencies(
        session_factory=TestingSessionLocal,
        github_client=FailIfCalledClient(),  # type: ignore[arg-type]
        submission_scope="public_visitor",
        app_config=Settings(PUBLIC_DEMO_MODE=True),
    )

    # Run multiple queued public jobs during the 10-second cooldown
    for idx in range(3):
        result = await fetch_pr(
            {
                "review_id": f"rev-blocked-{idx}",
                "pr_url": "https://github.com/octocat/repo/pull/1",
                "submission_scope": "public_visitor",
            },
            deps,
        )
        assert result["failed"] is True
        assert result["errors"][0]["code"] == "github_rate_limited"

    # Cooldown deadline must remain EXACTLY the original 10-second deadline
    active, current_deadline, _ = get_public_github_cooldown_state(now=now)
    assert active is True
    assert current_deadline == original_deadline

    # Expires naturally after original deadline
    expired, _, _ = get_public_github_cooldown_state(
        now=original_deadline + timedelta(milliseconds=100)
    )
    assert expired is False


@pytest.mark.asyncio
async def test_restored_public_429_and_403_http_handlers() -> None:
    # Public 429 sets cooldown and omits token advice
    def handler_429(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            429,
            headers={"Retry-After": "90"},
            json={"message": "You have exceeded a secondary rate limit."},
        )

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler_429),
        base_url="https://api.github.com",
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=True, retry_attempts=2)
        with pytest.raises(AppError) as exc_info:
            await gh.get_pull("octocat", "repo", 1)
    assert exc_info.value.code == "github_rate_limited"
    assert exc_info.value.status_code == 429
    assert "GITHUB_TOKEN" not in exc_info.value.message
    active, _, _ = get_public_github_cooldown_state()
    assert active is True

    # Genuine upstream response with longer wait CAN extend cooldown
    clear_public_github_cooldown()
    record_public_github_rate_limit(datetime.now(UTC) + timedelta(seconds=10))
    _, before_reset, _ = get_public_github_cooldown_state()
    assert before_reset is not None

    def handler_403_primary(request: httpx.Request) -> httpx.Response:
        reset_epoch = str(int((datetime.now(UTC) + timedelta(minutes=10)).timestamp()))
        return httpx.Response(
            403,
            headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": reset_epoch},
            json={"message": "API rate limit exceeded"},
        )

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler_403_primary),
        base_url="https://api.github.com",
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=True, retry_attempts=0)
        with pytest.raises(AppError):
            await gh.get_pull("octocat", "repo", 1)
    _, after_reset, _ = get_public_github_cooldown_state()
    assert after_reset is not None and after_reset > before_reset

    # Ordinary non-rate-limit 403 does NOT trigger cooldown
    clear_public_github_cooldown()

    def handler_403_perm(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            headers={"x-ratelimit-remaining": "50"},
            json={"message": "Resource not accessible by integration"},
        )

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler_403_perm),
        base_url="https://api.github.com",
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=True, retry_attempts=0)
        with pytest.raises(AppError) as exc_perm:
            await gh.get_pull("octocat", "repo", 1)
    assert exc_perm.value.code == "github_forbidden"
    active, _, _ = get_public_github_cooldown_state()
    assert active is False

    # Admin rate limit preserves diagnostic and does NOT trigger public cooldown
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handler_403_primary),
        base_url="https://api.github.com",
    ) as http_client:
        gh_admin = GitHubClient(client=http_client, public_mode=False, retry_attempts=0)
        with pytest.raises(AppError) as exc_admin:
            await gh_admin.get_pull("octocat", "repo", 1)
    assert exc_admin.value.code == "github_rate_limited"
    assert "GITHUB_TOKEN" in exc_admin.value.message
    active, _, _ = get_public_github_cooldown_state()
    assert active is False


def test_blank_public_token_uses_anonymous_mode() -> None:
    cfg = Settings(
        GITHUB_TOKEN=SecretStr("ghp_admin_secret_12345"),
        PUBLIC_GITHUB_READ_TOKEN=SecretStr("   "),
    )
    deps = GraphDependencies(submission_scope="public_visitor", app_config=cfg)
    pub_client = deps.get_github_client(public_only=True)
    assert "Authorization" not in pub_client._client.headers
