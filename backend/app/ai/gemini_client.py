"""Gemini AI client wrapper with retry, timeout, and schema validation."""

import asyncio
import logging
import secrets
from typing import Any, Protocol

from pydantic import SecretStr

from app.config import get_settings
from app.errors import AppError
from app.schemas.ai import AIReviewResponse

logger = logging.getLogger(__name__)

DEFAULT_REQUEST_TIMEOUT_SECONDS = 60.0
MAX_RETRY_ATTEMPTS = 3
INITIAL_BACKOFF_SECONDS = 1.0
BACKOFF_MULTIPLIER = 2.0
MAX_OUTPUT_TOKENS = 8192


def resolve_model_name(
    app_settings_model: str | None = None,
) -> str:
    """Resolve Gemini model according to configuration priority.

    Priority order:
    1. app_settings.gemini_model, when non-empty.
    2. GEMINI_MODEL from environment settings.

    Raises:
        AppError(code="ai_not_configured"): If model is missing.
    """
    settings = get_settings()
    if app_settings_model and app_settings_model.strip():
        return app_settings_model.strip()
    if settings.GEMINI_MODEL and settings.GEMINI_MODEL.strip():
        return settings.GEMINI_MODEL.strip()

    raise AppError(
        code="ai_not_configured",
        message=(
            "Gemini model is not configured. Set GEMINI_MODEL in environment "
            "or app settings."
        ),
        status_code=400,
    )


def resolve_gemini_config(
    app_settings_model: str | None = None,
) -> tuple[str, SecretStr]:
    """Resolve Gemini model and API key according to configuration priority.

    Raises:
        AppError(code="ai_not_configured"): If model or API key is missing.
    """
    settings = get_settings()
    model_name = resolve_model_name(app_settings_model)

    # Resolve API key: must be present and non-empty
    if (
        not settings.GEMINI_API_KEY
        or not settings.GEMINI_API_KEY.get_secret_value().strip()
    ):
        raise AppError(
            code="ai_not_configured",
            message="GEMINI_API_KEY is not configured.",
            status_code=400,
        )

    return model_name, settings.GEMINI_API_KEY


FALLBACK_MODELS: dict[str, str] = {
    "gemini-3.8-flash": "gemini-3.6-flash",
}


class GeminiClientProtocol(Protocol):
    """Protocol for Gemini AI review client to enable dependency injection."""

    async def generate_review(
        self,
        prompt: str,
        system_instruction: str,
        model: str,
    ) -> tuple[AIReviewResponse, int, int]:
        """Generate structured AI review response for a prompt.

        Returns:
            Tuple of (AIReviewResponse, prompt_tokens, candidate_tokens).
        """
        ...


class GeminiClient:
    """Production asynchronous client for Google Gemini using the official SDK."""

    def __init__(
        self,
        api_key: SecretStr | None = None,
        timeout_seconds: float = DEFAULT_REQUEST_TIMEOUT_SECONDS,
    ) -> None:
        self.timeout_seconds = timeout_seconds
        self._api_key = api_key
        self._sdk_client: Any = None

    def _get_sdk_client(self) -> Any:
        """Lazily initialize Google GenAI SDK client without logging secrets."""
        if self._sdk_client is None:
            from google import genai

            key_value = (
                self._api_key.get_secret_value()
                if self._api_key
                else get_settings().GEMINI_API_KEY.get_secret_value()
                if get_settings().GEMINI_API_KEY
                else None
            )
            if not key_value or not key_value.strip():
                raise AppError(
                    code="ai_not_configured",
                    message="GEMINI_API_KEY is not configured.",
                    status_code=400,
                )
            self._sdk_client = genai.Client(api_key=key_value)
        return self._sdk_client

    async def generate_review(
        self,
        prompt: str,
        system_instruction: str,
        model: str,
    ) -> tuple[AIReviewResponse, int, int]:
        """Generate structured review with retry, backoff, and fallback parsing."""
        (
            resp,
            tokens_in,
            tokens_out,
            _requests_used,
        ) = await self.generate_review_with_budget(
            prompt=prompt,
            system_instruction=system_instruction,
            model=model,
        )
        return resp, tokens_in, tokens_out

    async def generate_review_with_budget(
        self,
        prompt: str,
        system_instruction: str,
        model: str,
        max_requests: int | None = None,
        allowed_models: set[str] | None = None,
        max_output_tokens: int | None = None,
    ) -> tuple[AIReviewResponse, int, int, int]:
        """Generate structured review with request budget and model allowlist."""
        from google.genai import types

        if allowed_models is not None and model not in allowed_models:
            raise AppError(
                code="ai_model_not_allowed",
                message=(
                    f"Configured model '{model}' is not permitted in public demo mode."
                ),
                status_code=403,
                details={"requests_used": 0},
            )

        client = self._get_sdk_client()
        output_cap = (
            min(max_output_tokens, MAX_OUTPUT_TOKENS)
            if max_output_tokens is not None
            else MAX_OUTPUT_TOKENS
        )

        # Build primary config with structured schema enforcement
        try:
            config = types.GenerateContentConfig(
                system_instruction=system_instruction,
                response_mime_type="application/json",
                response_schema=AIReviewResponse,
                temperature=0.2,
                max_output_tokens=output_cap,
            )
        except (TypeError, ValueError) as exc:
            logger.warning(
                "SDK rejected response_schema (%s); falling back to JSON MIME output.",
                exc,
            )
            config = types.GenerateContentConfig(
                system_instruction=system_instruction,
                response_mime_type="application/json",
                temperature=0.2,
                max_output_tokens=output_cap,
            )

        active_model = model
        attempt = 0
        requests_used = 0
        backoff = INITIAL_BACKOFF_SECONDS

        def _resolve_allowed_fallback(current_model: str) -> str | None:
            candidate = FALLBACK_MODELS.get(current_model)
            if not candidate:
                return None
            if allowed_models is not None and candidate not in allowed_models:
                return None
            return candidate

        while attempt < MAX_RETRY_ATTEMPTS:
            if max_requests is not None and requests_used >= max_requests:
                raise AppError(
                    code="ai_budget_exhausted",
                    message=(
                        "Public AI request budget for this review has been reached."
                    ),
                    status_code=429,
                    details={"requests_used": requests_used},
                )

            attempt += 1
            requests_used += 1
            try:
                response = await asyncio.wait_for(
                    client.aio.models.generate_content(
                        model=active_model,
                        contents=prompt,
                        config=config,
                    ),
                    timeout=self.timeout_seconds,
                )

                # Check safety filters
                if hasattr(response, "candidates") and response.candidates:
                    candidate = response.candidates[0]
                    finish_reason = getattr(candidate, "finish_reason", None)
                    if finish_reason and str(finish_reason).upper() == "SAFETY":
                        raise AppError(
                            code="ai_blocked",
                            message="Gemini response was blocked by safety filters.",
                            status_code=422,
                            details={"requests_used": requests_used},
                        )

                # Extract token usage safely
                tokens_in = 0
                tokens_out = 0
                if (
                    hasattr(response, "usage_metadata")
                    and response.usage_metadata is not None
                ):
                    tokens_in = (
                        getattr(response.usage_metadata, "prompt_token_count", 0) or 0
                    )
                    tokens_out = (
                        getattr(response.usage_metadata, "candidates_token_count", 0)
                        or 0
                    )
                else:
                    logger.warning(
                        "Usage metadata missing from Gemini response; "
                        "recorded 0 tokens."
                    )

                # Parse response text into validated AIReviewResponse
                raw_text = getattr(response, "text", "") or ""
                if not raw_text.strip():
                    raise AppError(
                        code="ai_invalid_response",
                        message="Gemini returned an empty response.",
                        status_code=502,
                        details={
                            "tokens_in": tokens_in,
                            "tokens_out": tokens_out,
                            "requests_used": requests_used,
                        },
                    )

                try:
                    review_response = AIReviewResponse.model_validate_json(raw_text)
                    return review_response, tokens_in, tokens_out, requests_used
                except Exception as parse_exc:
                    logger.warning(
                        "Failed to parse Gemini response as AIReviewResponse: %s",
                        parse_exc,
                    )
                    raise AppError(
                        code="ai_invalid_response",
                        message="Gemini response did not match expected schema.",
                        status_code=502,
                        details={
                            "tokens_in": tokens_in,
                            "tokens_out": tokens_out,
                            "requests_used": requests_used,
                        },
                    ) from parse_exc

            except (AppError, asyncio.CancelledError):
                raise

            except TimeoutError as timeout_exc:
                logger.warning(
                    "Gemini request timed out on attempt %d/%d (%.1fs) for model %s",
                    attempt,
                    MAX_RETRY_ATTEMPTS,
                    self.timeout_seconds,
                    active_model,
                )
                if attempt >= MAX_RETRY_ATTEMPTS:
                    fallback_model = _resolve_allowed_fallback(active_model)
                    if fallback_model and (
                        max_requests is None or requests_used < max_requests
                    ):
                        logger.warning(
                            "%s timed out across %d attempts; falling back to %s",
                            active_model,
                            MAX_RETRY_ATTEMPTS,
                            fallback_model,
                        )
                        active_model = fallback_model
                        attempt = 0
                        backoff = INITIAL_BACKOFF_SECONDS
                        continue

                    raise AppError(
                        code="ai_unavailable",
                        message="Gemini API request timed out.",
                        status_code=503,
                        details={"requests_used": requests_used},
                    ) from timeout_exc

            except Exception as exc:
                err_str = str(exc)
                status_code = getattr(exc, "code", None)

                # 1. Non-retryable authentication or permission errors
                is_auth_error = (
                    status_code in {401, 403}
                    or any(code in err_str for code in ["401", "403"])
                    or any(
                        token in err_str.upper()
                        for token in [
                            "UNAUTHENTICATED",
                            "PERMISSION_DENIED",
                            "API_KEY_INVALID",
                            "INVALID_API_KEY",
                        ]
                    )
                )
                if is_auth_error:
                    logger.error(
                        "Non-retryable auth/permission error for Gemini API: %s",
                        err_str[:200],
                    )
                    resolved_status = (
                        403
                        if (
                            status_code == 403
                            or "403" in err_str
                            or "PERMISSION_DENIED" in err_str.upper()
                        )
                        else (status_code or 401)
                    )
                    raise AppError(
                        code="ai_not_configured"
                        if resolved_status == 401
                        else "ai_unavailable",
                        message="Gemini API authentication or permission failed.",
                        status_code=resolved_status,
                        details={"requests_used": requests_used},
                    ) from exc

                # 2. Permanent quota exhaustion (daily limit, billing, account cap)
                # Distinct from temporary per-minute rate limiting (RPM/TPM throttling)
                is_permanent_quota = any(
                    phrase in err_str.lower()
                    for phrase in [
                        "per day",
                        "daily quota",
                        "requests per day",
                        "queries per day",
                        "check your plan and billing details",
                        "insufficient quota",
                        "billing is not enabled",
                        "billing_disabled",
                    ]
                )
                if is_permanent_quota:
                    logger.error(
                        "Permanent Gemini quota exhaustion detected: %s",
                        err_str[:200],
                    )
                    raise AppError(
                        code="ai_rate_limited",
                        message="Gemini API daily quota exceeded.",
                        status_code=429,
                        details={"requests_used": requests_used},
                    ) from exc

                # 3. Fall back to gemini-3.6-flash if model returns 404 (if allowed)
                is_not_found = (
                    status_code == 404
                    or "404" in err_str
                    or "NOT_FOUND" in err_str.upper()
                )
                if is_not_found and active_model in (
                    "gemini-2.5-pro",
                    "gemini-2.5-flash",
                ):
                    fallback_model = FALLBACK_MODELS.get(
                        active_model, "gemini-3.6-flash"
                    )
                    if (
                        allowed_models is None or fallback_model in allowed_models
                    ) and (max_requests is None or requests_used < max_requests):
                        logger.warning(
                            "Model %s is unavailable; falling back to %s",
                            active_model,
                            fallback_model,
                        )
                        active_model = fallback_model
                        attempt = 0
                        backoff = INITIAL_BACKOFF_SECONDS
                        continue

                # 4. Check rate limiting (429) or transient server errors (500-504)
                is_rate_limited = (
                    status_code == 429
                    or "429" in err_str
                    or "RESOURCE_EXHAUSTED" in err_str.upper()
                )
                is_transient_server = (
                    status_code in {500, 502, 503, 504}
                    or any(code in err_str for code in ["500", "502", "503", "504"])
                    or "UNAVAILABLE" in err_str.upper()
                )

                if is_rate_limited or is_transient_server:
                    logger.warning(
                        "Transient failure attempt %d/%d (%s): %s. Retrying...",
                        attempt,
                        MAX_RETRY_ATTEMPTS,
                        active_model,
                        err_str[:150],
                    )
                    if attempt >= MAX_RETRY_ATTEMPTS:
                        fallback_model = _resolve_allowed_fallback(active_model)
                        if fallback_model and (
                            max_requests is None or requests_used < max_requests
                        ):
                            logger.warning(
                                "%s exhausted retries; falling back to %s",
                                active_model,
                                fallback_model,
                            )
                            active_model = fallback_model
                            attempt = 0
                            backoff = INITIAL_BACKOFF_SECONDS
                            continue

                        if is_rate_limited:
                            raise AppError(
                                code="ai_rate_limited",
                                message="Gemini API rate limit exceeded.",
                                status_code=429,
                                details={"requests_used": requests_used},
                            ) from exc
                        raise AppError(
                            code="ai_unavailable",
                            message="Gemini API is temporarily unavailable.",
                            status_code=503,
                            details={"requests_used": requests_used},
                        ) from exc
                else:
                    # Non-retryable client error
                    logger.error(
                        "Non-retryable Gemini error: %s",
                        err_str[:200],
                    )
                    raise AppError(
                        code="ai_unavailable",
                        message="Gemini API invocation failed.",
                        status_code=503,
                        details={"requests_used": requests_used},
                    ) from exc

            # Exponential backoff with jitter
            jitter = secrets.SystemRandom().uniform(0.0, 0.5)
            sleep_time = backoff + jitter
            await asyncio.sleep(sleep_time)
            backoff *= BACKOFF_MULTIPLIER

        raise AppError(
            code="ai_unavailable",
            message="Gemini API failed after maximum retry attempts.",
            status_code=503,
            details={"requests_used": requests_used},
        )


class FakeGeminiClient:
    """Test fake for Gemini API client ensuring zero network calls in tests."""

    def __init__(
        self,
        responses: list[AIReviewResponse] | None = None,
        raw_responses: list[str] | None = None,
        errors: list[Exception] | None = None,
        tokens_in: int = 150,
        tokens_out: int = 50,
        missing_usage_metadata: bool = False,
    ) -> None:
        self.responses = list(responses or [])
        self.raw_responses = list(raw_responses or [])
        self.errors = list(errors or [])
        self.tokens_in = tokens_in
        self.tokens_out = tokens_out
        self.missing_usage_metadata = missing_usage_metadata
        self.calls: list[dict[str, Any]] = []

    async def generate_review(
        self,
        prompt: str,
        system_instruction: str,
        model: str,
    ) -> tuple[AIReviewResponse, int, int]:
        """Record the call and return queued simulated response or raise error."""
        self.calls.append(
            {
                "prompt": prompt,
                "system_instruction": system_instruction,
                "model": model,
            }
        )

        if self.errors:
            err = self.errors.pop(0)
            raise err

        tin = 0 if self.missing_usage_metadata else self.tokens_in
        tout = 0 if self.missing_usage_metadata else self.tokens_out

        if self.raw_responses:
            raw = self.raw_responses.pop(0)
            try:
                parsed = AIReviewResponse.model_validate_json(raw)
                return parsed, tin, tout
            except Exception as exc:
                raise AppError(
                    code="ai_invalid_response",
                    message="Failed to parse raw fake JSON as AIReviewResponse.",
                    status_code=502,
                    details={"tokens_in": tin, "tokens_out": tout},
                ) from exc

        if self.responses:
            resp = self.responses.pop(0)
            return resp, tin, tout

        # Default empty review response
        return AIReviewResponse(findings=[]), tin, tout
