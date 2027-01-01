"""Rate limiting configuration and global API dependency using SlowAPI."""

from fastapi import Request, Response
from slowapi import Limiter
from slowapi.util import get_remote_address

# Configure rate limiter keyed by client remote IP address.
# Default limit: 120 requests/minute across general API endpoints (permits 2s polling).
limiter = Limiter(
    key_func=get_remote_address,
    default_limits=["120/minute"],
    headers_enabled=True,
)


def enforce_default_rate_limit(request: Request, response: Response) -> None:
    """Enforce SlowAPI default limits across all FastAPI routes, incl. nested routers.

    Skips routes explicitly marked `@limiter.exempt` or routes carrying their own
    `@limiter.limit(...)` decorator.
    """
    active_limiter = getattr(request.app.state, "limiter", limiter)
    if not active_limiter.enabled:
        return

    route = request.scope.get("route")
    endpoint = getattr(route, "endpoint", None) if route is not None else None
    if endpoint is None:
        return

    endpoint_name = f"{endpoint.__module__}.{endpoint.__name__}"
    if (
        endpoint_name in active_limiter._exempt_routes
        or endpoint_name in active_limiter._route_limits
        or endpoint_name in active_limiter._dynamic_route_limits
    ):
        return

    active_limiter._check_request_limit(request, endpoint, in_middleware=True)
    view_limit = getattr(request.state, "view_rate_limit", None)
    if view_limit is not None:
        active_limiter._inject_headers(response, view_limit)
