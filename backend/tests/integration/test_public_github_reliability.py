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
from app.db.models import PublicUsageEvent, Review
from app.db.session import get_db
from app.errors import AppError
from app.graph.nodes import GraphDependencies, fetch_pr
from app.main import create_app
from app.schemas.github import PRMetadata
from app.services.github_client import GitHubClient
from app.services.github_cooldown import (
    clear_public_github_cooldown,
    get_public_github_cooldown_state,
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


def _make_public_pr_payload(
    *,
    base_private: object = False,
    head_private: object = False,
    include_private: bool = True,
) -> dict:
    base_repo: dict = {"name": "repo"}
    head_repo: dict = {"name": "repo"}
    if include_private:
        if base_private is not None:
            base_repo["private"] = base_private
        if head_private is not None:
            head_repo["private"] = head_private
    return {
        "title": "Sample PR",
        "user": {"login": "octocat"},
        "base": {"sha": "aaa111", "ref": "main", "repo": base_repo},
        "head": {"sha": "bbb222", "ref": "feature", "repo": head_repo},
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
# Credential Isolation
# ==============================================================================


def test_public_github_client_uses_dedicated_token_never_admin() -> None:
    cfg = Settings(
        GITHUB_TOKEN=SecretStr("ghp_admin_secret_12345"),
        PUBLIC_GITHUB_READ_TOKEN=SecretStr("github_pat_public_read_67890"),
    )
    deps = GraphDependencies(submission_scope="public_visitor", app_config=cfg)
    client = deps.get_github_client(public_only=True)
    assert client._public_mode is True
    assert client._client.headers.get("Authorization") == (
        "Bearer github_pat_public_read_67890"
    )
    assert "ghp_admin_secret_12345" not in str(client._client.headers)


def test_public_github_client_stays_anonymous_without_public_token() -> None:
    cfg = Settings(
        GITHUB_TOKEN=SecretStr("ghp_admin_secret_12345"),
        PUBLIC_GITHUB_READ_TOKEN=None,
    )
    deps = GraphDependencies(submission_scope="public_visitor", app_config=cfg)
    client = deps.get_github_client(public_only=True)
    assert client._public_mode is True
    assert "Authorization" not in client._client.headers


def test_public_github_client_ignores_whitespace_only_public_token() -> None:
    cfg = Settings(
        GITHUB_TOKEN=SecretStr("ghp_admin_secret_12345"),
        PUBLIC_GITHUB_READ_TOKEN=SecretStr("   "),
    )
    deps = GraphDependencies(submission_scope="public_visitor", app_config=cfg)
    client = deps.get_github_client(public_only=True)
    assert "Authorization" not in client._client.headers


def test_private_github_client_uses_admin_token_only() -> None:
    cfg = Settings(
        GITHUB_TOKEN=SecretStr("ghp_admin_secret_12345"),
        PUBLIC_GITHUB_READ_TOKEN=SecretStr("github_pat_public_read_67890"),
    )
    deps = GraphDependencies(submission_scope="private", app_config=cfg)
    client = deps.get_github_client(public_only=False)
    assert client._public_mode is False
    assert (
        client._client.headers.get("Authorization") == "Bearer ghp_admin_secret_12345"
    )


# ==============================================================================
# Explicit Public Visibility Enforcement
# ==============================================================================


@pytest.mark.asyncio
async def test_public_snapshot_rejects_ambiguous_visibility_before_file_fetch() -> None:
    called_paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        called_paths.append(request.url.path)
        return httpx.Response(
            200,
            json=_make_public_pr_payload(include_private=False),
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


@pytest.mark.asyncio
async def test_public_snapshot_rejects_private_repo_before_file_fetch() -> None:
    called_paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        called_paths.append(request.url.path)
        return httpx.Response(
            200,
            json=_make_public_pr_payload(base_private=True, head_private=False),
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


def test_pr_metadata_visibility_mapping() -> None:
    assert PRMetadata.from_github_api(_make_public_pr_payload()).is_private is False
    assert (
        PRMetadata.from_github_api(
            _make_public_pr_payload(base_private=True, head_private=False)
        ).is_private
        is True
    )
    assert (
        PRMetadata.from_github_api(
            _make_public_pr_payload(include_private=False)
        ).is_private
        is None
    )


# ==============================================================================
# Rate-Limit Header Parsing & Error Messages
# ==============================================================================


def test_rate_limit_header_parsing_handles_valid_and_malformed_values() -> None:
    now = datetime(2027, 1, 2, 10, 0, 0, tzinfo=UTC)
    assert parse_retry_after_header("120", now=now) == now + timedelta(seconds=120)
    assert parse_retry_after_header("not-a-number", now=now) is None
    assert parse_retry_after_header(None, now=now) is None

    http_date = "Sat, 02 Jan 2027 10:05:00 GMT"
    parsed_date = parse_retry_after_header(http_date, now=now)
    assert parsed_date == now + timedelta(minutes=5)

    future_epoch = str(int((now + timedelta(minutes=10)).timestamp()))
    assert parse_ratelimit_reset_header(future_epoch, now=now) == now + timedelta(
        minutes=10
    )
    assert parse_ratelimit_reset_header("bad-epoch", now=now) is None
    past_epoch = str(int((now - timedelta(minutes=5)).timestamp()))
    assert parse_ratelimit_reset_header(past_epoch, now=now) is None


@pytest.mark.asyncio
async def test_public_429_and_403_rate_limit_omit_token_advice_and_set_cooldown() -> (
    None
):
    def handler_429(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            429,
            headers={"Retry-After": "90"},
            json={"message": "You have exceeded a secondary rate limit."},
        )

    transport = httpx.MockTransport(handler_429)
    async with httpx.AsyncClient(
        transport=transport, base_url="https://api.github.com"
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=True, retry_attempts=2)
        with pytest.raises(AppError) as exc_info:
            await gh.get_pull("octocat", "repo", 1)

    err = exc_info.value
    assert err.code == "github_rate_limited"
    assert err.status_code == 429
    assert "GITHUB_TOKEN" not in err.message
    assert "Configure a valid" not in err.message
    assert "temporarily limiting requests" in err.message
    active, reset_at, retry_secs = get_public_github_cooldown_state()
    assert active is True
    assert reset_at is not None
    assert 1 <= retry_secs <= 90


@pytest.mark.asyncio
async def test_public_403_non_rate_limit_does_not_trigger_cooldown() -> None:
    def handler_403(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            headers={"x-ratelimit-remaining": "50"},
            json={"message": "Resource not accessible by integration"},
        )

    transport = httpx.MockTransport(handler_403)
    async with httpx.AsyncClient(
        transport=transport, base_url="https://api.github.com"
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=True, retry_attempts=0)
        with pytest.raises(AppError) as exc_info:
            await gh.get_pull("octocat", "repo", 1)

    assert exc_info.value.code == "github_forbidden"
    active, _, _ = get_public_github_cooldown_state()
    assert active is False


@pytest.mark.asyncio
async def test_admin_403_rate_limit_preserves_operator_diagnostic() -> None:
    def handler_403(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            headers={"x-ratelimit-remaining": "0"},
            json={"message": "API rate limit exceeded"},
        )

    transport = httpx.MockTransport(handler_403)
    async with httpx.AsyncClient(
        transport=transport, base_url="https://api.github.com"
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=False, retry_attempts=0)
        with pytest.raises(AppError) as exc_info:
            await gh.get_pull("octocat", "repo", 1)

    assert exc_info.value.code == "github_rate_limited"
    assert "GITHUB_TOKEN" in exc_info.value.message
    active, _, _ = get_public_github_cooldown_state()
    assert active is False


# ==============================================================================
# Cooldown API Behavior & Quota Protection
# ==============================================================================


def test_public_cooldown_blocks_submissions_without_consuming_quota_and_recovers() -> (
    None
):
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

    # Capabilities report cooldown active for visitors
    cap_resp = client.get("/api/capabilities")
    assert cap_resp.status_code == 200
    cap_data = cap_resp.json()
    assert cap_data["public_github_rate_limited"] is True
    assert cap_data["public_submissions_available"] is False
    assert cap_data["public_github_retry_after_seconds"] >= 1

    # Admin capabilities remain available
    admin_cap = client.get(
        "/api/capabilities", headers={"X-Access-Token": "admin-secret-token"}
    )
    assert admin_cap.status_code == 200
    assert admin_cap.json()["public_submissions_available"] is True

    # Public submission is rejected with 429 and Retry-After WITHOUT consuming quota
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

    # Admin submission is NOT blocked by public cooldown
    with patch("app.api.reviews.run_review"):
        admin_submit = client.post(
            "/api/reviews",
            json={"pr_url": "https://github.com/octocat/hello-world/pull/1"},
            headers={"X-Access-Token": "admin-secret-token"},
        )
    assert admin_submit.status_code == 202

    # Expiry restores public availability automatically
    expired_check, _, _ = get_public_github_cooldown_state(
        now=future + timedelta(seconds=1)
    )
    assert expired_check is False
    recovered_cap = client.get("/api/capabilities")
    assert recovered_cap.json()["public_github_rate_limited"] is False
    assert recovered_cap.json()["public_submissions_available"] is True


@pytest.mark.asyncio
async def test_fetch_pr_node_records_public_cooldown_on_rate_limit() -> None:
    settings = Settings(PUBLIC_DEMO_MODE=True)
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            headers={"x-ratelimit-remaining": "0", "retry-after": "180"},
            json={"message": "API rate limit exceeded"},
        )

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(
        transport=transport, base_url="https://api.github.com"
    ) as http_client:
        gh = GitHubClient(client=http_client, public_mode=True, retry_attempts=0)
        deps = GraphDependencies(
            session_factory=TestingSessionLocal,
            github_client=gh,
            submission_scope="public_visitor",
            app_config=settings,
        )
        result = await fetch_pr(
            {
                "review_id": "rev-test-1",
                "pr_url": "https://github.com/octocat/repo/pull/1",
                "submission_scope": "public_visitor",
            },
            deps,
        )

    assert result["failed"] is True
    assert result["errors"][0]["code"] == "github_rate_limited"
    assert "GITHUB_TOKEN" not in result["errors"][0]["message"]
    active, _, retry_secs = get_public_github_cooldown_state()
    assert active is True
    assert retry_secs >= 1
