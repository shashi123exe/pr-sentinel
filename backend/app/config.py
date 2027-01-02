"""Application configuration management using Pydantic Settings."""

import secrets
from functools import lru_cache
from pathlib import Path
from typing import Self

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Locate backend root and project root .env files safely
BACKEND_DIR = Path(__file__).resolve().parent.parent
WORKSPACE_DIR = BACKEND_DIR.parent
ENV_FILES = (
    BACKEND_DIR / ".env",
    WORKSPACE_DIR / ".env",
)


class Settings(BaseSettings):
    """PR Sentinel application settings loaded from environment variables and .env."""

    model_config = SettingsConfigDict(
        env_file=ENV_FILES,
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    # Authentication & Integrations
    GITHUB_TOKEN: SecretStr | None = Field(
        default=None,
        description="GitHub personal access token for admin/private API requests",
    )
    PUBLIC_GITHUB_READ_TOKEN: SecretStr | None = Field(
        default=None,
        description=(
            "Optional dedicated fine-grained read-only GitHub token for public "
            "repository PR fetches only (never falls back to GITHUB_TOKEN)"
        ),
    )
    GEMINI_API_KEY: SecretStr | None = Field(
        default=None,
        description="Google Gemini API key, optional at startup",
    )
    GEMINI_MODEL: str | None = Field(
        default=None,
        description="Gemini model identifier without hardcoded fallback",
    )

    # Database
    DATABASE_URL: str = Field(
        default="sqlite:///./pr_sentinel.db",
        description="SQLAlchemy database connection URL",
    )

    # Access Control & Cost Protection
    APP_ACCESS_TOKEN: SecretStr | None = Field(
        default=None,
        description="Shared bearer token for API / admin access protection",
    )
    MAX_REVIEWS_PER_DAY: int = Field(
        default=50,
        ge=0,
        description="Rolling 24h review limit to prevent LLM exhaustion; 0 disables",
    )

    # Public Demo Mode & Free-Tier Protection
    PUBLIC_DEMO_MODE: bool = Field(
        default=False,
        description="Enable public demo mode (false preserves private deployment)",
    )
    PUBLIC_SUBMISSIONS_ENABLED: bool = Field(
        default=True,
        description="Allow unauthenticated public PR submissions in public demo mode",
    )
    PUBLIC_AI_ENABLED: bool = Field(
        default=False,
        description="Enable Gemini AI execution for public visitor reviews",
    )
    PUBLIC_ALLOWED_AI_MODELS: str = Field(
        default="gemini-3.8-flash,gemini-3.6-flash",
        description="Comma-separated free-tier Gemini models permitted for public mode",
    )
    PUBLIC_MAX_REVIEWS_PER_DAY: int = Field(
        default=5,
        ge=0,
        description="Rolling 24h global public review submission limit; 0 disables",
    )
    PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY: int = Field(
        default=2,
        ge=0,
        description="Rolling 24h per-visitor public review limit; 0 disables",
    )
    PUBLIC_MAX_REVIEWS_PER_IP_PER_DAY: int = Field(
        default=3,
        ge=0,
        description="Rolling 24h per-IP public review limit; 0 disables",
    )
    PUBLIC_MAX_CONCURRENT_REVIEWS: int = Field(
        default=1,
        ge=1,
        le=5,
        description="Maximum actively executing reviews at one time",
    )
    PUBLIC_MAX_PENDING_REVIEWS: int = Field(
        default=2,
        ge=0,
        le=10,
        description="Maximum queued pending reviews before rejecting new submissions",
    )
    PUBLIC_MAX_FILES: int = Field(
        default=15,
        ge=1,
        le=200,
        description="Maximum touched files inspected per public visitor review",
    )
    PUBLIC_MAX_DIFF_BYTES: int = Field(
        default=100_000,
        ge=1000,
        le=5_000_000,
        description="Maximum cumulative diff bytes per public visitor review",
    )
    PUBLIC_AI_MAX_REQUESTS_PER_REVIEW: int = Field(
        default=3,
        ge=1,
        le=20,
        description="Max Gemini requests (incl. retries/fallbacks) per public review",
    )
    PUBLIC_AI_MAX_INPUT_TOKENS_PER_REVIEW: int = Field(
        default=25_000,
        ge=1000,
        le=200_000,
        description="Max estimated prompt tokens per public visitor review",
    )
    PUBLIC_AI_MAX_OUTPUT_TOKENS_PER_REVIEW: int = Field(
        default=4096,
        ge=256,
        le=8192,
        description="Max Gemini output tokens per request in public mode",
    )
    PUBLIC_AI_MAX_REQUESTS_PER_DAY: int = Field(
        default=15,
        ge=0,
        description="Rolling 24h global Gemini request limit across public reviews",
    )
    PUBLIC_SESSION_SECRET: SecretStr | None = Field(
        default=None,
        description="Optional HMAC signing key for anonymous visitor session cookies",
    )
    PUBLIC_COOKIE_SECURE: bool | None = Field(
        default=None,
        description="Override Secure flag on visitor cookies; None auto-detects HTTPS",
    )
    REQUIRE_PRODUCTION_SAFEGUARDS: bool = Field(
        default=False,
        description=(
            "Fail fast at startup if required production PostgreSQL URL or secrets "
            "are missing/unsafe (Render blueprint only; false preserves local dev)"
        ),
    )

    # CORS
    CORS_ORIGINS: str = Field(
        default="http://localhost:5173,http://127.0.0.1:5173",
        description="Comma-separated allowed origins for CORS",
    )

    # Logging
    LOG_LEVEL: str = Field(
        default="INFO",
        description="Logging level (DEBUG, INFO, WARNING, ERROR, CRITICAL)",
    )

    # Frontend Static Serving (Single-service deployment mode)
    SERVE_FRONTEND: bool = Field(
        default=False,
        description="Serve compiled React SPA from static directory",
    )
    FRONTEND_DIST_DIR: str = Field(
        default="",
        description="Path to frontend production dist directory",
    )

    @property
    def cors_origins_list(self) -> list[str]:
        """Return parsed, stripped list of allowed CORS origins."""
        if not self.CORS_ORIGINS.strip():
            return []
        return [
            origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()
        ]

    @property
    def public_allowed_ai_models_list(self) -> list[str]:
        """Return parsed list of Gemini models allowed for public reviews."""
        if not self.PUBLIC_ALLOWED_AI_MODELS.strip():
            return []
        return [
            m.strip() for m in self.PUBLIC_ALLOWED_AI_MODELS.split(",") if m.strip()
        ]

    @model_validator(mode="after")
    def validate_distinct_github_tokens(self) -> Self:
        """Reject identical non-empty GITHUB_TOKEN and PUBLIC_GITHUB_READ_TOKEN."""
        admin_tok = (
            self.GITHUB_TOKEN.get_secret_value().strip() if self.GITHUB_TOKEN else ""
        )
        public_tok = (
            self.PUBLIC_GITHUB_READ_TOKEN.get_secret_value().strip()
            if self.PUBLIC_GITHUB_READ_TOKEN
            else ""
        )
        if admin_tok and public_tok and secrets.compare_digest(admin_tok, public_tok):
            raise ValueError(
                "GITHUB_TOKEN and PUBLIC_GITHUB_READ_TOKEN must be distinct "
                "credentials."
            )
        return self

    def validate_production_safeguards(self) -> None:
        """Fail closed at startup when production safeguards are enabled."""
        if not self.REQUIRE_PRODUCTION_SAFEGUARDS:
            return

        db_url = (self.DATABASE_URL or "").strip().lower()
        if not db_url or db_url.startswith("sqlite"):
            raise RuntimeError(
                "Production startup blocked: DATABASE_URL must target PostgreSQL "
                "(SQLite or empty DATABASE_URL is not permitted when "
                "REQUIRE_PRODUCTION_SAFEGUARDS=true)."
            )
        if not (
            db_url.startswith("postgres://")
            or db_url.startswith("postgresql://")
            or db_url.startswith("postgresql+psycopg://")
        ):
            raise RuntimeError(
                "Production startup blocked: DATABASE_URL must use a PostgreSQL scheme."
            )

        admin_tok = (
            self.APP_ACCESS_TOKEN.get_secret_value().strip()
            if self.APP_ACCESS_TOKEN
            else ""
        )
        if not admin_tok:
            raise RuntimeError(
                "Production startup blocked: APP_ACCESS_TOKEN must be configured."
            )

        if self.PUBLIC_DEMO_MODE:
            session_sec = (
                self.PUBLIC_SESSION_SECRET.get_secret_value().strip()
                if self.PUBLIC_SESSION_SECRET
                else ""
            )
            if not session_sec:
                raise RuntimeError(
                    "Production startup blocked: PUBLIC_SESSION_SECRET must be "
                    "configured when PUBLIC_DEMO_MODE=true."
                )


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
