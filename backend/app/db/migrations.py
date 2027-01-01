"""Backward-compatible schema migrations for SQLite and PostgreSQL.

Forward migration guarantees:
- Preserves all existing `reviews`, `review_files`, `findings`, and `app_settings` rows.
- Explicitly adds missing columns on pre-existing `reviews` tables rather than
  relying on `Base.metadata.create_all()`.
- Keeps all historical review records private (`is_published_example=False`,
  `submission_scope='private'`).
- Creates composite and visibility indexes idempotently.

Rollback notes (PostgreSQL / SQLite >= 3.35):
- `DROP TABLE IF EXISTS public_usage_events;`
- `DROP INDEX IF EXISTS ix_reviews_is_published_example;`
- `DROP INDEX IF EXISTS ix_reviews_owner_session_hash;`
- `ALTER TABLE reviews DROP COLUMN IF EXISTS ai_requests_count;`
- `ALTER TABLE reviews DROP COLUMN IF EXISTS analysis_mode;`
- `ALTER TABLE reviews DROP COLUMN IF EXISTS submission_scope;`
- `ALTER TABLE reviews DROP COLUMN IF EXISTS submitted_ip_hash;`
- `ALTER TABLE reviews DROP COLUMN IF EXISTS owner_session_hash;`
- `ALTER TABLE reviews DROP COLUMN IF EXISTS published_at;`
- `ALTER TABLE reviews DROP COLUMN IF EXISTS is_published_example;`
"""

import logging

from sqlalchemy import Engine, inspect, text

logger = logging.getLogger(__name__)

_SQLITE_ADD_COLUMNS: tuple[tuple[str, str], ...] = (
    (
        "dropped_findings_count",
        "ALTER TABLE reviews ADD COLUMN "
        "dropped_findings_count INTEGER NOT NULL DEFAULT 0",
    ),
    (
        "is_published_example",
        "ALTER TABLE reviews ADD COLUMN "
        "is_published_example INTEGER NOT NULL DEFAULT 0",
    ),
    ("published_at", "ALTER TABLE reviews ADD COLUMN published_at DATETIME"),
    (
        "owner_session_hash",
        "ALTER TABLE reviews ADD COLUMN owner_session_hash VARCHAR(64)",
    ),
    (
        "submitted_ip_hash",
        "ALTER TABLE reviews ADD COLUMN submitted_ip_hash VARCHAR(64)",
    ),
    (
        "submission_scope",
        "ALTER TABLE reviews ADD COLUMN "
        "submission_scope VARCHAR(20) NOT NULL DEFAULT 'private'",
    ),
    (
        "analysis_mode",
        "ALTER TABLE reviews ADD COLUMN "
        "analysis_mode VARCHAR(32) NOT NULL DEFAULT 'ai_assisted'",
    ),
    (
        "ai_requests_count",
        "ALTER TABLE reviews ADD COLUMN ai_requests_count INTEGER NOT NULL DEFAULT 0",
    ),
)

_POSTGRES_ADD_COLUMNS: tuple[tuple[str, str], ...] = (
    (
        "dropped_findings_count",
        "ALTER TABLE reviews ADD COLUMN "
        "dropped_findings_count INTEGER NOT NULL DEFAULT 0",
    ),
    (
        "is_published_example",
        "ALTER TABLE reviews ADD COLUMN "
        "is_published_example BOOLEAN NOT NULL DEFAULT FALSE",
    ),
    (
        "published_at",
        "ALTER TABLE reviews ADD COLUMN published_at TIMESTAMP WITH TIME ZONE",
    ),
    (
        "owner_session_hash",
        "ALTER TABLE reviews ADD COLUMN owner_session_hash VARCHAR(64)",
    ),
    (
        "submitted_ip_hash",
        "ALTER TABLE reviews ADD COLUMN submitted_ip_hash VARCHAR(64)",
    ),
    (
        "submission_scope",
        "ALTER TABLE reviews ADD COLUMN "
        "submission_scope VARCHAR(20) NOT NULL DEFAULT 'private'",
    ),
    (
        "analysis_mode",
        "ALTER TABLE reviews ADD COLUMN "
        "analysis_mode VARCHAR(32) NOT NULL DEFAULT 'ai_assisted'",
    ),
    (
        "ai_requests_count",
        "ALTER TABLE reviews ADD COLUMN ai_requests_count INTEGER NOT NULL DEFAULT 0",
    ),
)


def run_schema_migrations(target_engine: Engine) -> None:
    """Apply additive, backward-compatible schema migrations safely."""
    is_postgres = target_engine.dialect.name == "postgresql"
    column_stmts = _POSTGRES_ADD_COLUMNS if is_postgres else _SQLITE_ADD_COLUMNS

    with target_engine.connect() as conn:
        inspector = inspect(conn)
        table_names = set(inspector.get_table_names())

        if "reviews" in table_names:
            existing_cols = {col["name"] for col in inspector.get_columns("reviews")}
            for col_name, stmt in column_stmts:
                if col_name not in existing_cols:
                    conn.execute(text(stmt))
                    logger.info("Migrated reviews table: added column '%s'.", col_name)

            conn.execute(
                text(
                    "CREATE INDEX IF NOT EXISTS ix_reviews_is_published_example "
                    "ON reviews (is_published_example)"
                )
            )
            conn.execute(
                text(
                    "CREATE INDEX IF NOT EXISTS ix_reviews_owner_session_hash "
                    "ON reviews (owner_session_hash)"
                )
            )

        if "findings" in table_names:
            conn.execute(
                text(
                    "CREATE INDEX IF NOT EXISTS ix_findings_review_id_status "
                    "ON findings (review_id, status)"
                )
            )
            conn.execute(
                text(
                    "CREATE INDEX IF NOT EXISTS ix_findings_review_id_category "
                    "ON findings (review_id, category)"
                )
            )

        conn.commit()
