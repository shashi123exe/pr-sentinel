"""Comprehensive tests for Public Demo Mode, isolation, quotas, and AI safeguards."""

import asyncio
import sqlite3
import uuid
from collections.abc import Generator
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.ai.gemini_client import GeminiClient
from app.config import Settings, get_settings
from app.db.models import (
    Category,
    Finding,
    FindingStatus,
    Review,
    ReviewFile,
    ReviewStatus,
    Severity,
    Source,
)
from app.db.session import build_engine, get_db, init_db
from app.errors import AppError
from app.graph.nodes import GraphDependencies
from app.main import create_app
from app.rate_limit import limiter
from app.schemas.analysis import StaticAnalysisResult, StaticFinding
from app.schemas.github import ChangedFile, PRMetadata, PRSnapshot
from app.services.review_runner import run_review

ADMIN_SECRET = "super-secret-admin-token-2027"


def _make_public_test_app(
    tmp_path: Path,
    name: str = "pub",
    **setting_overrides,
) -> tuple[TestClient, sessionmaker, Settings]:
    db_file = tmp_path / f"{name}.db"
    db_url = f"sqlite:///{db_file.as_posix()}"
    defaults = {
        "DATABASE_URL": db_url,
        "PUBLIC_DEMO_MODE": True,
        "PUBLIC_SUBMISSIONS_ENABLED": True,
        "PUBLIC_AI_ENABLED": False,
        "APP_ACCESS_TOKEN": SecretStr(ADMIN_SECRET),
        "GITHUB_TOKEN": SecretStr("ghp_server_secret_token_should_never_leak"),
        "GEMINI_API_KEY": SecretStr("AIzaFakeTestKeyForUnitTestsOnly1234567890"),
        "GEMINI_MODEL": "gemini-3.8-flash",
        "MAX_REVIEWS_PER_DAY": 50,
        "PUBLIC_MAX_REVIEWS_PER_DAY": 5,
        "PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY": 2,
        "PUBLIC_MAX_REVIEWS_PER_IP_PER_DAY": 3,
        "PUBLIC_MAX_CONCURRENT_REVIEWS": 1,
        "PUBLIC_MAX_PENDING_REVIEWS": 2,
        "PUBLIC_MAX_FILES": 15,
        "PUBLIC_MAX_DIFF_BYTES": 100_000,
        "PUBLIC_AI_MAX_REQUESTS_PER_REVIEW": 3,
        "PUBLIC_AI_MAX_REQUESTS_PER_DAY": 15,
        "PUBLIC_SESSION_SECRET": SecretStr("hmac-test-signing-key-2027"),
        "LOG_LEVEL": "WARNING",
    }
    defaults.update(setting_overrides)
    test_settings = Settings(**defaults)

    test_engine = build_engine(db_url)
    init_db(engine_override=test_engine)
    test_session_factory = sessionmaker(
        autocommit=False, autoflush=False, bind=test_engine
    )

    def override_get_db() -> Generator[Session, None, None]:
        db = test_session_factory()
        try:
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    application = create_app(settings_override=test_settings)
    application.dependency_overrides[get_db] = override_get_db
    application.dependency_overrides[get_settings] = lambda: test_settings
    application.state.engine = test_engine
    application.state.session_factory = test_session_factory
    limiter.reset()

    client = TestClient(application)
    return client, test_session_factory, test_settings


def _seed_review_with_children(
    session_factory: sessionmaker,
    *,
    is_published_example: bool = False,
    status: ReviewStatus = ReviewStatus.COMPLETED,
    owner_session_hash: str | None = None,
    submission_scope: str = "private",
    analysis_mode: str = "ai_assisted",
) -> tuple[str, int]:
    rid = str(uuid.uuid4())
    with session_factory() as db:
        review = Review(
            id=rid,
            pr_url="https://github.com/fastapi/fastapi/pull/16387",
            owner="fastapi",
            repo="fastapi",
            pr_number=16387,
            pr_title="Seeded review",
            pr_author="octocat",
            base_sha="a" * 40,
            head_sha="b" * 40,
            status=status,
            current_stage="completed" if status == ReviewStatus.COMPLETED else "queued",
            warnings=[],
            is_published_example=is_published_example,
            published_at=datetime.now(UTC) if is_published_example else None,
            owner_session_hash=owner_session_hash,
            submission_scope=submission_scope,
            analysis_mode=analysis_mode,
        )
        db.add(review)
        db.flush()

        db.add(
            ReviewFile(
                review_id=rid,
                path="app/main.py",
                status="modified",
                additions=5,
                deletions=1,
                patch="@@ -1,1 +1,2 @@\n+print('hi')",
                language="python",
            )
        )
        finding = Finding(
            review_id=rid,
            file_path="app/main.py",
            line_start=1,
            line_end=1,
            title="Test finding",
            severity=Severity.LOW,
            category=Category.CODE_QUALITY,
            source=Source.STATIC,
            tool_name="ruff",
            rule_id="F401",
            evidence="import os",
            explanation="Unused import",
            confidence=0.95,
            fingerprint=f"fp-{rid}",
            status=FindingStatus.OPEN,
        )
        db.add(finding)
        db.commit()
        db.refresh(finding)
        return rid, finding.id


@pytest.fixture(autouse=True)
def _clean_limiter() -> Generator[None, None, None]:
    limiter.enabled = True
    limiter.reset()
    yield
    limiter.enabled = True
    limiter.reset()


class TestPublicCapabilitiesAndAuth:
    """Verify public capabilities, fail-closed admin checks, and mode separation."""

    def test_public_dashboard_and_capabilities_without_credentials(
        self, tmp_path: Path
    ) -> None:
        client, session_factory, _ = _make_public_test_app(tmp_path, name="caps")
        pub_id, _ = _seed_review_with_children(
            session_factory, is_published_example=True
        )
        priv_id, _ = _seed_review_with_children(
            session_factory, is_published_example=False
        )

        with client:
            caps_res = client.get("/api/capabilities")
            assert caps_res.status_code == 200
            assert "no-store" in caps_res.headers.get("cache-control", "")
            caps = caps_res.json()
            assert caps["public_demo_mode"] is True
            assert caps["public_submissions_enabled"] is True
            assert caps["published_examples_count"] == 1
            assert caps["published_examples_available"] is True
            assert caps["ai_review_available"] is False
            assert caps["ai_review_mode"] == "static_only"
            assert caps["authenticated_admin"] is False
            assert caps["admin_auth_configured"] is True
            assert ADMIN_SECRET not in caps_res.text

            list_res = client.get("/api/reviews")
            assert list_res.status_code == 200
            data = list_res.json()
            assert data["total"] == 1
            ids = [item["id"] for item in data["items"]]
            assert pub_id in ids
            assert priv_id not in ids

    def test_missing_or_blank_admin_token_fails_closed_in_public_mode(
        self, tmp_path: Path
    ) -> None:
        for bad_secret in (None, SecretStr(""), SecretStr("   ")):
            client, session_factory, _ = _make_public_test_app(
                tmp_path,
                name=f"failclosed_{id(bad_secret)}",
                APP_ACCESS_TOKEN=bad_secret,
            )
            rid, fid = _seed_review_with_children(
                session_factory, is_published_example=True
            )
            with client:
                assert client.get("/api/settings").status_code == 403
                assert (
                    client.put("/api/settings", json={"max_files": 10}).status_code
                    == 403
                )
                assert client.delete(f"/api/reviews/{rid}").status_code == 403
                assert (
                    client.patch(
                        f"/api/findings/{fid}", json={"status": "approved"}
                    ).status_code
                    == 403
                )
                assert (
                    client.patch(
                        f"/api/reviews/{rid}/publication",
                        json={
                            "is_published_example": True,
                            "verified_safe_for_public": True,
                        },
                    ).status_code
                    == 403
                )
                assert client.post("/api/auth/verify").status_code == 403

    def test_anonymous_and_invalid_admin_operations_rejected(
        self, tmp_path: Path
    ) -> None:
        client, session_factory, _ = _make_public_test_app(tmp_path, name="anon_rej")
        rid, fid = _seed_review_with_children(
            session_factory, is_published_example=True
        )
        with client:
            for hdrs in ({}, {"X-Access-Token": "wrong-secret"}):
                assert client.get("/api/settings", headers=hdrs).status_code == 401
                assert (
                    client.put(
                        "/api/settings", json={"max_files": 10}, headers=hdrs
                    ).status_code
                    == 401
                )
                assert (
                    client.delete(f"/api/reviews/{rid}", headers=hdrs).status_code
                    == 401
                )
                assert (
                    client.patch(
                        f"/api/findings/{fid}",
                        json={"status": "approved"},
                        headers=hdrs,
                    ).status_code
                    == 401
                )
                assert (
                    client.patch(
                        f"/api/reviews/{rid}/publication",
                        json={
                            "is_published_example": False,
                            "verified_safe_for_public": False,
                        },
                        headers=hdrs,
                    ).status_code
                    == 401
                )

    def test_valid_admin_authentication_and_publication_workflow(
        self, tmp_path: Path
    ) -> None:
        client, session_factory, _ = _make_public_test_app(tmp_path, name="admin_ok")
        priv_id, fid = _seed_review_with_children(
            session_factory, is_published_example=False
        )
        incomplete_id, _ = _seed_review_with_children(
            session_factory,
            is_published_example=False,
            status=ReviewStatus.RUNNING,
        )
        admin_headers = {"X-Access-Token": ADMIN_SECRET}

        with client:
            assert (
                client.post("/api/auth/verify", headers=admin_headers).status_code
                == 200
            )
            caps = client.get("/api/capabilities", headers=admin_headers).json()
            assert caps["authenticated_admin"] is True

            # Admin can read/update settings
            assert client.get("/api/settings", headers=admin_headers).status_code == 200

            # Publishing without verified_safe_for_public=True is rejected
            unverified = client.patch(
                f"/api/reviews/{priv_id}/publication",
                json={"is_published_example": True, "verified_safe_for_public": False},
                headers=admin_headers,
            )
            assert unverified.status_code == 422

            # Publishing an incomplete review is rejected
            incomplete = client.patch(
                f"/api/reviews/{incomplete_id}/publication",
                json={"is_published_example": True, "verified_safe_for_public": True},
                headers=admin_headers,
            )
            assert incomplete.status_code == 422

            # Verified publication succeeds and exposes review to visitors
            pub = client.patch(
                f"/api/reviews/{priv_id}/publication",
                json={"is_published_example": True, "verified_safe_for_public": True},
                headers=admin_headers,
            )
            assert pub.status_code == 200
            assert pub.json()["is_published_example"] is True

            # Anonymous visitor now sees published example
            anon_list = client.get("/api/reviews").json()
            assert [r["id"] for r in anon_list["items"]] == [priv_id]

            # Admin can triage finding and delete review
            assert (
                client.patch(
                    f"/api/findings/{fid}",
                    json={"status": "approved"},
                    headers=admin_headers,
                ).status_code
                == 200
            )
            assert (
                client.delete(
                    f"/api/reviews/{priv_id}", headers=admin_headers
                ).status_code
                == 204
            )

    def test_private_mode_regression_requires_token_for_all_non_health_routes(
        self, tmp_path: Path
    ) -> None:
        client, session_factory, _ = _make_public_test_app(
            tmp_path,
            name="priv_reg",
            PUBLIC_DEMO_MODE=False,
        )
        rid, fid = _seed_review_with_children(
            session_factory, is_published_example=True
        )
        with client:
            assert client.get("/api/health").status_code == 200
            caps = client.get("/api/capabilities").json()
            assert caps["public_demo_mode"] is False
            assert caps["authenticated_admin"] is False

            # Even published reviews remain protected when PUBLIC_DEMO_MODE=False
            assert client.get("/api/reviews").status_code == 401
            assert client.get(f"/api/reviews/{rid}").status_code == 401
            assert client.get(f"/api/reviews/{rid}/files").status_code == 401
            assert client.get(f"/api/reviews/{rid}/findings").status_code == 401
            assert client.get(f"/api/findings/{fid}").status_code == 401
            assert (
                client.post(
                    "/api/reviews",
                    json={"pr_url": "https://github.com/org/repo/pull/1"},
                ).status_code
                == 401
            )
            assert client.get("/api/settings").status_code == 401

            admin_headers = {"X-Access-Token": ADMIN_SECRET}
            assert client.get("/api/reviews", headers=admin_headers).status_code == 200
            assert client.get("/api/settings", headers=admin_headers).status_code == 200


class TestVisitorIsolationAndOwnership:
    """Verify historical privacy and cookie-based visitor review isolation."""

    def test_historical_privacy_and_cross_visitor_isolation(
        self, tmp_path: Path
    ) -> None:
        client_a, session_factory, settings = _make_public_test_app(
            tmp_path, name="iso"
        )
        hist_id, hist_fid = _seed_review_with_children(
            session_factory, is_published_example=False
        )
        pub_id, pub_fid = _seed_review_with_children(
            session_factory, is_published_example=True
        )

        client_b = TestClient(client_a.app)

        with patch("app.api.reviews.run_review", new_callable=AsyncMock):
            # Visitor A submits a PR -> receives HttpOnly visitor session cookie
            sub_a = client_a.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/fastapi/fastapi/pull/101"},
            )
            assert sub_a.status_code == 202
            rev_a_id = sub_a.json()["id"]
            assert "pr_sentinel_visitor" in client_a.cookies

        # Seed a finding for Visitor A's review
        with session_factory() as db:
            f_a = Finding(
                review_id=rev_a_id,
                file_path="a.py",
                line_start=1,
                line_end=1,
                title="Visitor A finding",
                severity=Severity.LOW,
                category=Category.CODE_QUALITY,
                source=Source.STATIC,
                tool_name="ruff",
                rule_id="F401",
                evidence="import sys",
                explanation="Unused",
                confidence=0.9,
                fingerprint=f"fp-a-{rev_a_id}",
                status=FindingStatus.OPEN,
            )
            db.add(f_a)
            db.commit()
            db.refresh(f_a)
            rev_a_fid = f_a.id

        # Visitor A can read own review, files, findings, and published example
        assert client_a.get(f"/api/reviews/{rev_a_id}").status_code == 200
        assert client_a.get(f"/api/reviews/{rev_a_id}/files").status_code == 200
        assert client_a.get(f"/api/reviews/{rev_a_id}/findings").status_code == 200
        assert client_a.get(f"/api/findings/{rev_a_fid}").status_code == 200
        assert client_a.get(f"/api/reviews/{pub_id}").status_code == 200
        assert client_a.get(f"/api/findings/{pub_fid}").status_code == 200

        # Visitor A is forbidden from private historical review across all endpoints
        assert client_a.get(f"/api/reviews/{hist_id}").status_code == 403
        assert client_a.get(f"/api/reviews/{hist_id}/files").status_code == 403
        assert client_a.get(f"/api/reviews/{hist_id}/findings").status_code == 403
        assert client_a.get(f"/api/findings/{hist_fid}").status_code == 403

        # Visitor B (different session) cannot see Visitor A's or historical reviews
        list_b = client_b.get("/api/reviews").json()
        assert [item["id"] for item in list_b["items"]] == [pub_id]
        assert client_b.get(f"/api/reviews/{rev_a_id}").status_code == 403
        assert client_b.get(f"/api/reviews/{rev_a_id}/files").status_code == 403
        assert client_b.get(f"/api/reviews/{rev_a_id}/findings").status_code == 403
        assert client_b.get(f"/api/findings/{rev_a_fid}").status_code == 403

        # Tampered cookie is rejected and grants no access
        client_b.cookies.set(
            "pr_sentinel_visitor", "tamperedtoken12345678901234567890.bad"
        )
        assert client_b.get(f"/api/reviews/{rev_a_id}").status_code == 403


class TestQuotasConcurrencyAndRateLimits:
    """Verify rolling quotas, non-replenishment on deletion, and concurrency caps."""

    def test_visitor_and_global_quotas_not_replenished_by_deletion(
        self, tmp_path: Path
    ) -> None:
        client, session_factory, _ = _make_public_test_app(
            tmp_path,
            name="quotas",
            PUBLIC_MAX_REVIEWS_PER_DAY=3,
            PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY=2,
            PUBLIC_MAX_REVIEWS_PER_IP_PER_DAY=10,
            PUBLIC_MAX_PENDING_REVIEWS=5,
        )
        admin_headers = {"X-Access-Token": ADMIN_SECRET}

        with patch("app.api.reviews.run_review", new_callable=AsyncMock):
            r1 = client.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/org/repo/pull/1"},
            )
            assert r1.status_code == 202
            id1 = r1.json()["id"]

            r2 = client.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/org/repo/pull/2"},
            )
            assert r2.status_code == 202

            # 3rd submission from same visitor hits per-visitor daily limit (2)
            r3 = client.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/org/repo/pull/3"},
            )
            assert r3.status_code == 429
            assert r3.json()["error"]["code"] == "visitor_daily_limit_reached"
            assert int(r3.headers["Retry-After"]) >= 1

            # Admin deletes one of the visitor's reviews
            assert (
                client.delete(f"/api/reviews/{id1}", headers=admin_headers).status_code
                == 204
            )

            # Visitor quota MUST NOT be replenished by deletion
            r4 = client.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/org/repo/pull/4"},
            )
            assert r4.status_code == 429
            assert r4.json()["error"]["code"] == "visitor_daily_limit_reached"

            # Reset per-minute SlowAPI IP burst limit so we test the 24h global DB quota
            limiter.reset()

            # A second fresh visitor hits the global public daily limit (3) after 1 more
            client2 = TestClient(client.app)
            r5 = client2.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/org/repo/pull/5"},
            )
            assert r5.status_code == 202

            client3 = TestClient(client.app)
            r6 = client3.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/org/repo/pull/6"},
            )
            assert r6.status_code == 429
            assert r6.json()["error"]["code"] == "public_daily_limit_reached"

    def test_pending_queue_rejection_and_concurrency_serialization(
        self, tmp_path: Path
    ) -> None:
        client, session_factory, _ = _make_public_test_app(
            tmp_path,
            name="queue",
            PUBLIC_MAX_CONCURRENT_REVIEWS=1,
            PUBLIC_MAX_PENDING_REVIEWS=1,
        )
        # Seed 1 running and 1 queued review in DB
        _seed_review_with_children(session_factory, status=ReviewStatus.RUNNING)
        _seed_review_with_children(session_factory, status=ReviewStatus.QUEUED)

        with patch("app.api.reviews.run_review", new_callable=AsyncMock):
            res = client.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/org/repo/pull/77"},
            )
            assert res.status_code == 429
            assert res.json()["error"]["code"] == "queue_full"
            assert res.headers.get("Retry-After") == "30"

    def test_global_rate_limit_middleware_active_and_health_exempt(
        self, tmp_path: Path
    ) -> None:
        client, _, _ = _make_public_test_app(tmp_path, name="ratelimit")
        limiter.reset()
        # Health check is exempt even if repeated >120 times
        for _ in range(125):
            assert client.get("/api/health").status_code == 200

        # Non-exempt public GET endpoint enforces default 120/minute limit
        for _ in range(120):
            assert client.get("/api/reviews").status_code == 200
        blocked = client.get("/api/reviews")
        assert blocked.status_code == 429
        assert blocked.json()["error"]["code"] == "rate_limit_exceeded"

    @pytest.mark.asyncio
    async def test_concurrent_execution_semaphore_serializes_active_reviews(
        self, tmp_path: Path
    ) -> None:
        _, session_factory, settings = _make_public_test_app(
            tmp_path, name="sem", PUBLIC_MAX_CONCURRENT_REVIEWS=1
        )
        rid1, _ = _seed_review_with_children(
            session_factory,
            status=ReviewStatus.QUEUED,
            submission_scope="public_visitor",
        )
        rid2, _ = _seed_review_with_children(
            session_factory,
            status=ReviewStatus.QUEUED,
            submission_scope="public_visitor",
        )

        active = 0
        max_seen = 0

        async def _slow_ainvoke(*_args, **_kwargs):
            nonlocal active, max_seen
            active += 1
            max_seen = max(max_seen, active)
            await asyncio.sleep(0.05)
            active -= 1
            return {"failed": False}

        fake_graph = MagicMock()
        fake_graph.ainvoke = AsyncMock(side_effect=_slow_ainvoke)

        deps1 = GraphDependencies(
            session_factory=session_factory,
            submission_scope="public_visitor",
            app_config=settings,
        )
        deps2 = GraphDependencies(
            session_factory=session_factory,
            submission_scope="public_visitor",
            app_config=settings,
        )
        await asyncio.gather(
            run_review(rid1, deps=deps1, compiled_app=fake_graph),
            run_review(rid2, deps=deps2, compiled_app=fake_graph),
        )
        assert max_seen == 1


class TestPublicPipelineAndGeminiSafeguards:
    """Verify public-only GitHub access, static-only fallback, and AI request caps."""

    @pytest.mark.asyncio
    async def test_public_visitor_rejects_private_repo_and_omits_github_token(
        self, tmp_path: Path
    ) -> None:
        _, session_factory, settings = _make_public_test_app(tmp_path, name="priv_repo")
        deps = GraphDependencies(
            session_factory=session_factory,
            submission_scope="public_visitor",
            app_config=settings,
        )
        # Verify GraphDependencies creates public-only GitHubClient without token
        gh_client = deps.get_github_client()
        assert gh_client._token is None
        assert "Authorization" not in gh_client._client.headers
        await deps.aclose()

        # Mock GitHubClient returning is_private=True metadata
        mock_gh = AsyncMock()
        mock_gh.fetch_pr_snapshot.return_value = PRSnapshot(
            metadata=PRMetadata(
                title="Private PR",
                author="dev",
                base_sha="a" * 40,
                head_sha="b" * 40,
                base_ref="main",
                head_ref="feat",
                state="open",
                html_url="https://github.com/org/private/pull/1",
                is_private=True,
            ),
            files=[],
            truncated=False,
        )
        rid, _ = _seed_review_with_children(
            session_factory,
            status=ReviewStatus.QUEUED,
            submission_scope="public_visitor",
        )
        final_state = await run_review(
            rid,
            deps=GraphDependencies(
                session_factory=session_factory,
                github_client=mock_gh,
                submission_scope="public_visitor",
                app_config=settings,
            ),
        )
        assert final_state["failed"] is True
        with session_factory() as db:
            rev = db.scalar(select(Review).where(Review.id == rid))
            assert rev is not None
            assert rev.status == ReviewStatus.FAILED
            assert rev.error_code == "private_repo_not_allowed"
            assert rev.analysis_mode == "failed"

    @pytest.mark.asyncio
    async def test_public_static_only_mode_completes_without_gemini_calls(
        self, tmp_path: Path
    ) -> None:
        _, session_factory, settings = _make_public_test_app(
            tmp_path, name="static_only", PUBLIC_AI_ENABLED=False
        )
        rid, _ = _seed_review_with_children(
            session_factory,
            status=ReviewStatus.QUEUED,
            submission_scope="public_visitor",
        )

        mock_gh = AsyncMock()
        mock_gh.fetch_pr_snapshot.return_value = PRSnapshot(
            metadata=PRMetadata(
                title="Clean PR",
                author="dev",
                base_sha="a" * 40,
                head_sha="b" * 40,
                base_ref="main",
                head_ref="feat",
                state="open",
                changed_files=1,
                html_url="https://github.com/org/pub/pull/1",
                is_private=False,
            ),
            files=[
                ChangedFile(
                    path="src/ok.py",
                    status="modified",
                    additions=1,
                    deletions=0,
                    patch="@@ -1,0 +1,1 @@\n+x = 1",
                )
            ],
            truncated=False,
        )
        mock_gh.get_file_content.return_value = "x = 1\n"

        mock_runner = AsyncMock()
        mock_runner.run.return_value = StaticAnalysisResult(
            findings=[], tool_errors=[], tools_run=["ruff", "bandit"]
        )
        mock_gemini = AsyncMock()

        final_state = await run_review(
            rid,
            deps=GraphDependencies(
                session_factory=session_factory,
                github_client=mock_gh,
                gemini_client=mock_gemini,
                analysis_runner=mock_runner,
                submission_scope="public_visitor",
                app_config=settings,
            ),
        )
        assert final_state["failed"] is False
        assert mock_gemini.generate_review.call_count == 0
        with session_factory() as db:
            rev = db.scalar(select(Review).where(Review.id == rid))
            assert rev is not None
            assert rev.status == ReviewStatus.COMPLETED
            assert rev.analysis_mode == "static_only"
            assert rev.ai_requests_count == 0

    @pytest.mark.asyncio
    async def test_public_ai_request_budget_caps_retries_and_fallbacks(
        self, tmp_path: Path
    ) -> None:
        fake_sdk = MagicMock()
        fake_sdk.aio.models.generate_content = AsyncMock(
            side_effect=Exception("503 UNAVAILABLE")
        )
        client = GeminiClient(api_key=SecretStr("AIzaFakeKey"), timeout_seconds=5.0)
        client._sdk_client = fake_sdk

        with patch("app.ai.gemini_client.asyncio.sleep", new_callable=AsyncMock):
            with pytest.raises(AppError) as exc_info:
                await client.generate_review_with_budget(
                    prompt="p",
                    system_instruction="s",
                    model="gemini-3.8-flash",
                    max_requests=2,
                    allowed_models={"gemini-3.8-flash", "gemini-3.6-flash"},
                )
        # Strictly capped at 2 total SDK calls despite 3-retry default & fallback
        assert fake_sdk.aio.models.generate_content.call_count == 2
        assert exc_info.value.details["requests_used"] == 2

    @pytest.mark.asyncio
    async def test_public_ai_blocks_disallowed_or_paid_fallback_models(
        self, tmp_path: Path
    ) -> None:
        fake_sdk = MagicMock()
        fake_sdk.aio.models.generate_content = AsyncMock(
            side_effect=Exception("503 UNAVAILABLE")
        )
        client = GeminiClient(api_key=SecretStr("AIzaFakeKey"), timeout_seconds=5.0)
        client._sdk_client = fake_sdk

        # Explicit disallowed model fails immediately with zero SDK calls
        with pytest.raises(AppError) as exc_info:
            await client.generate_review_with_budget(
                prompt="p",
                system_instruction="s",
                model="gemini-2.5-pro",
                allowed_models={"gemini-3.8-flash", "gemini-3.6-flash"},
            )
        assert exc_info.value.code == "ai_model_not_allowed"
        assert fake_sdk.aio.models.generate_content.call_count == 0

        # If fallback target gemini-3.6-flash is NOT in allowed_models, do not fall back
        with patch("app.ai.gemini_client.asyncio.sleep", new_callable=AsyncMock):
            with pytest.raises(AppError) as exc2:
                await client.generate_review_with_budget(
                    prompt="p",
                    system_instruction="s",
                    model="gemini-3.8-flash",
                    max_requests=6,
                    allowed_models={"gemini-3.8-flash"},
                )
        assert exc2.value.code == "ai_unavailable"
        assert fake_sdk.aio.models.generate_content.call_count == 3

    @pytest.mark.asyncio
    async def test_public_ai_provider_quota_exhausted_falls_back_to_static_only(
        self, tmp_path: Path
    ) -> None:
        _, session_factory, settings = _make_public_test_app(
            tmp_path, name="ai_quota", PUBLIC_AI_ENABLED=True
        )
        rid, _ = _seed_review_with_children(
            session_factory,
            status=ReviewStatus.QUEUED,
            submission_scope="public_visitor",
        )
        mock_gh = AsyncMock()
        mock_gh.fetch_pr_snapshot.return_value = PRSnapshot(
            metadata=PRMetadata(
                title="PR",
                author="dev",
                base_sha="a" * 40,
                head_sha="b" * 40,
                base_ref="main",
                head_ref="feat",
                state="open",
                changed_files=1,
                html_url="https://github.com/org/pub/pull/1",
                is_private=False,
            ),
            files=[
                ChangedFile(
                    path="src/app.py",
                    status="modified",
                    additions=1,
                    deletions=0,
                    patch="@@ -1,0 +1,1 @@\n+assert True",
                )
            ],
            truncated=False,
        )
        mock_gh.get_file_content.return_value = "assert True\n"
        mock_runner = AsyncMock()
        mock_runner.run.return_value = StaticAnalysisResult(
            findings=[
                StaticFinding(
                    file_path="src/app.py",
                    line_start=1,
                    line_end=1,
                    title="[B101] assert used",
                    severity=Severity.LOW,
                    category=Category.SECURITY,
                    tool_name="bandit",
                    rule_id="B101",
                    evidence="assert True",
                    explanation="Assert used",
                    confidence=0.9,
                )
            ],
            tool_errors=[],
            tools_run=["bandit"],
        )
        mock_gemini = AsyncMock()
        mock_gemini.generate_review.side_effect = AppError(
            code="ai_rate_limited",
            message="Gemini API daily quota exceeded.",
            status_code=429,
            details={"requests_used": 1},
        )

        final_state = await run_review(
            rid,
            deps=GraphDependencies(
                session_factory=session_factory,
                github_client=mock_gh,
                gemini_client=mock_gemini,
                analysis_runner=mock_runner,
                submission_scope="public_visitor",
                app_config=settings,
            ),
        )
        assert final_state["failed"] is False
        with session_factory() as db:
            rev = db.scalar(select(Review).where(Review.id == rid))
            assert rev is not None
            assert rev.status == ReviewStatus.COMPLETED
            assert rev.analysis_mode == "quota_exhausted"


class TestDatabaseBackwardCompatibleMigration:
    """Verify additive migrations preserve legacy databases without create_all edits."""

    def test_legacy_sqlite_schema_migrates_safely_and_keeps_rows_private(
        self, tmp_path: Path
    ) -> None:
        legacy_db = tmp_path / "legacy_pre_public.db"
        raw_conn = sqlite3.connect(legacy_db)
        try:
            raw_conn.executescript(
                """
                CREATE TABLE reviews (
                    id VARCHAR(36) PRIMARY KEY,
                    pr_url VARCHAR(500) NOT NULL,
                    owner VARCHAR(100) NOT NULL DEFAULT '',
                    repo VARCHAR(100) NOT NULL DEFAULT '',
                    pr_number INTEGER NOT NULL DEFAULT 0,
                    pr_title VARCHAR(500) NOT NULL DEFAULT '',
                    pr_author VARCHAR(100) NOT NULL DEFAULT '',
                    base_sha VARCHAR(40) NOT NULL DEFAULT '',
                    head_sha VARCHAR(40) NOT NULL DEFAULT '',
                    status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED',
                    current_stage VARCHAR(50) NOT NULL DEFAULT 'completed',
                    error_code VARCHAR(50),
                    error_message TEXT,
                    files_changed INTEGER NOT NULL DEFAULT 0,
                    additions INTEGER NOT NULL DEFAULT 0,
                    deletions INTEGER NOT NULL DEFAULT 0,
                    truncated INTEGER NOT NULL DEFAULT 0,
                    llm_model VARCHAR(100) NOT NULL DEFAULT '',
                    llm_tokens_in INTEGER NOT NULL DEFAULT 0,
                    llm_tokens_out INTEGER NOT NULL DEFAULT 0,
                    warnings TEXT NOT NULL DEFAULT '[]',
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    completed_at DATETIME
                );
                INSERT INTO reviews (id, pr_url, owner, repo, pr_number, pr_title)
                VALUES (
                    'legacy-rev-1',
                    'https://github.com/org/priv/pull/9',
                    'org',
                    'priv',
                    9,
                    'Legacy Historical PR'
                );
                """
            )
            raw_conn.commit()
        finally:
            raw_conn.close()

        eng = build_engine(f"sqlite:///{legacy_db.as_posix()}")
        init_db(engine_override=eng)
        SessionMaker = sessionmaker(autocommit=False, autoflush=False, bind=eng)
        with SessionMaker() as db:
            legacy_row = db.scalar(select(Review).where(Review.id == "legacy-rev-1"))
            assert legacy_row is not None
            assert legacy_row.pr_title == "Legacy Historical PR"
            assert legacy_row.is_published_example is False
            assert legacy_row.submission_scope == "private"
        eng.dispose()

    def test_quota_messages_use_singular_and_plural_grammar(
        self, tmp_path: Path
    ) -> None:
        from app.api.reviews import _review_noun

        assert _review_noun(1) == "review"
        assert _review_noun(0) == "reviews"
        assert _review_noun(2) == "reviews"

        client, _, _ = _make_public_test_app(
            tmp_path,
            name="quota_grammar",
            PUBLIC_MAX_REVIEWS_PER_DAY=1,
            PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY=1,
        )
        with patch("app.api.reviews.run_review", new_callable=AsyncMock):
            r1 = client.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/octocat/hello-world/pull/1"},
            )
            assert r1.status_code == 202
            client.cookies.clear()
            r2 = client.post(
                "/api/reviews",
                json={"pr_url": "https://github.com/octocat/hello-world/pull/2"},
            )
            assert r2.status_code == 429
            body = r2.json()["error"]
            assert body["code"] == "public_daily_limit_reached"
            assert "(1 review per 24 hours)" in body["message"]
            assert "1 reviews" not in body["message"]
