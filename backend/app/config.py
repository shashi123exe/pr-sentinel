"""Application configuration management using Pydantic Settings."""

from functools import lru_cache
from pathlib import Path

from pydantic import Field, SecretStr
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
    )

    # Authentication & Integrations
    GITHUB_TOKEN: SecretStr | None = Field(
        default=None,
        description="GitHub personal access token for API requests",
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


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
