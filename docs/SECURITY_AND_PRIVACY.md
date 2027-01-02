# Security & Privacy

This document summarizes the security boundaries, credential handling, and visitor privacy model implemented in PR Sentinel.

## Public vs. Administrator Boundaries

- When `PUBLIC_DEMO_MODE=true`, anonymous visitors can browse published example reviews and submit eligible public GitHub pull requests (when `PUBLIC_SUBMISSIONS_ENABLED=true`).
- Administrative operations—settings (`GET`/`PATCH /api/settings`), publishing/unpublishing examples (`PATCH /api/reviews/{id}/publication`), deleting reviews (`DELETE /api/reviews/{id}`), and viewing private reviews—require `APP_ACCESS_TOKEN`.
- Anonymous requests to protected endpoints fail closed with HTTP `401` or `403`.

## GitHub Credential Isolation

- Public visitor requests use only the optional `PUBLIC_GITHUB_READ_TOKEN` (intended for a fine-grained PAT scoped strictly to **Public Repositories (read-only)**).
- Public requests **never** fall back to `GITHUB_TOKEN`.
- `Settings` rejects identical non-empty `GITHUB_TOKEN` and `PUBLIC_GITHUB_READ_TOKEN` values (after whitespace trimming) and uses `hide_input_in_errors=True` so validation errors never reveal raw secret values.
- `GraphDependencies` maintains separate managed public and private HTTP clients, preventing credential bleed across scopes.
- The GitHub client enforces the fixed `https://api.github.com` origin and disables redirect following (`follow_redirects=False`).

## Fail-Closed Public Visibility Checks

- `PRMetadata.is_private` defaults to `None` (unknown).
- In public mode, both `base.repo` and `head.repo` must be non-empty objects with exact boolean `private=False` and no non-public, `null`, or contradictory `visibility` value before changed files are requested.

## Visitor Session Isolation & Published Examples

- Public submissions issue an `HttpOnly`, `SameSite=Lax` anonymous session cookie (HMAC-signed when `PUBLIC_SESSION_SECRET` is configured). Only the SHA-256 session digest is stored.
- Visitors can access only their own unpublished reviews and explicitly published examples.
- Public API responses (`ReviewOut`, `ReviewListItem`, `FindingOut`, `ReviewFileOut`) exclude `owner_session_hash`, `submitted_ip_hash`, tokens, and internal operator advice.
- Legacy stored `github_rate_limited` errors are sanitized on read for public visitors without modifying database records.

## Rate-Limit Cooldown & Quota Protection

- GitHub `429` and `403` rate-limit responses activate a temporary process-local public cooldown respecting `Retry-After` and `x-ratelimit-reset`.
- Locally blocked queued jobs return directly without extending the active cooldown.
- New public submissions during cooldown are rejected with HTTP `429` and `Retry-After` **before** inserting a `public_usage_events` row, consuming zero quota.
- Ordinary `403` permission errors do not trigger cooldown, and admin operations are unaffected by public cooldown.

## Known Limitations

- Process-local cooldown storage resets on server restart and suits single-worker deployments (`--workers 1`). Multi-worker deployments require a shared store such as PostgreSQL or Redis.
- Static analyzers run in temporary directories with stripped environments, isolated flags, and timeouts, rather than OS-level kernel sandboxing.
