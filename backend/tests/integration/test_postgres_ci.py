"""Real PostgreSQL integration tests executed in CI against a disposable container.

Skipped automatically on local machines where TEST_DATABASE_URL is not configured.
"""

import os
import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, inspect, select, text
from sqlalchemy.orm import sessionmaker

from app.db.migrations import run_schema_migrations
from app.db.models import AppSettings, PublicUsageEvent, Review, ReviewStatus
from app.db.session import (
    build_engine,
    init_db,
    normalize_database_url,
    validate_test_database_url,
)

TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")


@pytest.mark.postgres
@pytest.mark.skipif(
    not TEST_DATABASE_URL,
    reason="TEST_DATABASE_URL not set; skipping PostgreSQL integration test",
)
def test_postgres_fresh_init_migrations_privacy_and_accounting() -> None:
    """Verify full PostgreSQL schema init, idempotency, defaults, and usage ledger."""
    assert TEST_DATABASE_URL is not None
    validate_test_database_url(TEST_DATABASE_URL)
    eng = build_engine(normalize_database_url(TEST_DATABASE_URL))
    try:
        # 1. Fresh initialization & idempotent repeated migrations
        init_db(engine_override=eng)
        run_schema_migrations(eng)
        init_db(engine_override=eng)

        tables = set(inspect(eng).get_table_names())
        assert {
            "reviews",
            "review_files",
            "findings",
            "app_settings",
            "public_usage_events",
        }.issubset(tables)

        SessionMaker = sessionmaker(autocommit=False, autoflush=False, bind=eng)
        rev_id = f"pg-ci-{uuid.uuid4().hex[:12]}"
        with SessionMaker() as db:
            # 2. Private & unpublished defaults preserved
            db.add(
                Review(
                    id=rev_id,
                    pr_url="https://github.com/octocat/hello-world/pull/99",
                    owner="octocat",
                    repo="hello-world",
                    pr_number=99,
                    pr_title="PG CI Synthetic Review",
                    status=ReviewStatus.COMPLETED,
                    current_stage="completed",
                    created_at=datetime.now(UTC),
                )
            )
            db.commit()

            fetched = db.scalar(select(Review).where(Review.id == rev_id))
            assert fetched is not None
            assert fetched.is_published_example is False
            assert fetched.submission_scope == "private"

            # 3. Public usage event accounting & visitor isolation
            ev = PublicUsageEvent(
                review_id=rev_id,
                visitor_session_hash="a" * 64,
                ip_hash="b" * 64,
                ai_requests_count=0,
                ai_tokens_in=0,
                ai_tokens_out=0,
                created_at=datetime.now(UTC),
            )
            db.add(ev)
            db.commit()

            vis_a_count = db.scalar(
                select(func.count(PublicUsageEvent.id)).where(
                    PublicUsageEvent.visitor_session_hash == "a" * 64
                )
            )
            vis_b_count = db.scalar(
                select(func.count(PublicUsageEvent.id)).where(
                    PublicUsageEvent.visitor_session_hash == "c" * 64
                )
            )
            assert vis_a_count == 1
            assert vis_b_count == 0

            # 4. Settings persistence
            cfg = db.scalar(select(AppSettings).where(AppSettings.id == 1))
            assert cfg is not None
            orig_max_files = cfg.max_files
            cfg.max_files = 42
            db.commit()

        with SessionMaker() as db2:
            cfg2 = db2.scalar(select(AppSettings).where(AppSettings.id == 1))
            assert cfg2 is not None
            assert cfg2.max_files == 42
            cfg2.max_files = orig_max_files

            # Clean up synthetic rows created by this test only
            db2.execute(
                text("DELETE FROM public_usage_events WHERE review_id = :rid"),
                {"rid": rev_id},
            )
            db2.execute(text("DELETE FROM reviews WHERE id = :rid"), {"rid": rev_id})
            db2.commit()
    finally:
        eng.dispose()
