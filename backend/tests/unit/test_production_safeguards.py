"""Unit tests for opt-in production startup safeguards."""

import pytest
from pydantic import SecretStr

from app.config import Settings


class TestProductionSafeguards:
    """Verify safeguards fail closed when enabled without affecting local dev."""

    def test_disabled_by_default_allows_local_sqlite(self) -> None:
        settings = Settings(_env_file=None)
        assert settings.REQUIRE_PRODUCTION_SAFEGUARDS is False
        settings.validate_production_safeguards()

    def test_rejects_sqlite_when_enabled(self) -> None:
        settings = Settings(
            _env_file=None,
            REQUIRE_PRODUCTION_SAFEGUARDS=True,
            DATABASE_URL="sqlite:///./pr_sentinel.db",
            APP_ACCESS_TOKEN=SecretStr("admin-token"),
            PUBLIC_SESSION_SECRET=SecretStr("session-secret"),
        )
        with pytest.raises(RuntimeError, match="PostgreSQL"):
            settings.validate_production_safeguards()

    def test_rejects_missing_admin_token_when_enabled(self) -> None:
        settings = Settings(
            _env_file=None,
            REQUIRE_PRODUCTION_SAFEGUARDS=True,
            DATABASE_URL="postgresql://user:pass@localhost:5432/pr_sentinel_test",
            APP_ACCESS_TOKEN=None,
            PUBLIC_SESSION_SECRET=SecretStr("session-secret"),
        )
        with pytest.raises(RuntimeError, match="APP_ACCESS_TOKEN"):
            settings.validate_production_safeguards()

    def test_rejects_missing_session_secret_in_public_mode(self) -> None:
        settings = Settings(
            _env_file=None,
            REQUIRE_PRODUCTION_SAFEGUARDS=True,
            PUBLIC_DEMO_MODE=True,
            DATABASE_URL="postgresql://user:pass@localhost:5432/pr_sentinel_test",
            APP_ACCESS_TOKEN=SecretStr("admin-token"),
            PUBLIC_SESSION_SECRET=None,
        )
        with pytest.raises(RuntimeError, match="PUBLIC_SESSION_SECRET"):
            settings.validate_production_safeguards()

    def test_passes_with_valid_postgres_and_secrets_without_leaking(self) -> None:
        settings = Settings(
            _env_file=None,
            REQUIRE_PRODUCTION_SAFEGUARDS=True,
            PUBLIC_DEMO_MODE=True,
            DATABASE_URL="postgres://user:supersecret@localhost:5432/pr_sentinel_test",
            APP_ACCESS_TOKEN=SecretStr("admin-token"),
            PUBLIC_SESSION_SECRET=SecretStr("session-secret"),
        )
        settings.validate_production_safeguards()

    def test_error_message_does_not_leak_connection_string(self) -> None:
        secret_url = "mysql://user:do-not-leak-password@host:3306/db"
        settings = Settings(
            _env_file=None,
            REQUIRE_PRODUCTION_SAFEGUARDS=True,
            DATABASE_URL=secret_url,
            APP_ACCESS_TOKEN=SecretStr("admin-token"),
        )
        with pytest.raises(RuntimeError) as exc_info:
            settings.validate_production_safeguards()
        assert "do-not-leak-password" not in str(exc_info.value)
