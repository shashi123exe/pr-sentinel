"""API routing module for PR Sentinel."""

from fastapi import APIRouter, Depends

from app.api.auth import require_admin
from app.api.auth import router as auth_router
from app.api.findings import router as findings_router
from app.api.health import router as health_router
from app.api.reviews import router as reviews_router
from app.api.settings import router as settings_router
from app.rate_limit import enforce_default_rate_limit

api_router = APIRouter(
    prefix="/api",
    dependencies=[Depends(enforce_default_rate_limit)],
)

# Health and public capability/auth verification routes
api_router.include_router(health_router)
api_router.include_router(auth_router)

# Global settings remain strictly administrator-only
api_router.include_router(settings_router, dependencies=[Depends(require_admin)])

# Reviews and findings enforce fine-grained per-endpoint authorization
api_router.include_router(reviews_router)
api_router.include_router(findings_router)

__all__ = ["api_router"]
