# Security & Privacy

This document summarizes the security boundaries, credential handling, and visitor privacy model implemented in PR Sentinel. It describes current design controls and known limitations honestly rather than offering absolute guarantees.

## Public vs. Administrator Boundaries

- In public demo mode (`PUBLIC_DEMO_MODE=true`), anonymous visitors can browse published examples and submit eligible public GitHub pull requests (when `PUBLIC_SUBMISSIONS_ENABLED=true`).
- Protected operations—settings (`GET`/`PATCH /api/settings`), publishing/unpublishing examples (`PATCH /api/reviews/{id}/publication`), deleting reviews (`DELETE /api/reviews/{id}`), and accessing other users' private reviews—require a valid `APP_ACCESS_TOKEN`.
- Anonymous requests to protected endpoints return HTTP `401` or `403`.

## GitHub Credential Isolation

- Public visitor requests use only the optional `PUBLIC_GITHUB_READ_TOKEN` (intended for a fine-grained PAT scoped strictly to **Public Repositories (read-only)**).
- Public requests never fall back to `GITHUB_TOKEN`.
- `Settings` rejects identical non-empty `GITHUB_TOKEN` and `PUBLIC_GITHUB_READ_TOKEN` values (after whitespace trimming) and sets `hide_input_in_errors=True` so validation errors omit raw inputs.
- `GraphDependencies` caches separate managed public and private HTTP clients to prevent credential bleed across scopes.
- The GitHub client enforces the fixed `https://api.github.com` origin and disables redirect following (`follow_redirects=False`).

## Fail-Closed Public Visibility Checks

- `PRMetadata.is_private` defaults to `None` (unknown).
- In public mode, both `base.repo` and `head.repo` must be non-empty objects with exact boolean `private=False` and no non-public, `null`, or contradictory `visibility` value before changed files are requested.

## Visitor Sessions, Hashed IP & Published Examples

- Anonymous public submissions issue an `HttpOnly`, `SameSite=Lax` session cookie (`Secure` controlled by `PUBLIC_COOKIE_SECURE` or HTTPS detection, HMAC-signed when `PUBLIC_SESSION_SECRET` is set).
- Only the SHA-256 digest of the session token (`owner_session_hash` / `visitor_session_hash`) is stored in the database.
- Client IP addresses are SHA-256 hashed (`submitted_ip_hash` / `ip_hash`) solely for rolling 24-hour quota accounting in `public_usage_events`. Raw IP addresses are not stored in those columns.
- Visitors can access only their own unpublished reviews and explicitly published examples.
- Public response schemas (`ReviewOut`, `ReviewListItem`, `FindingOut`, `ReviewFileOut`) exclude session hashes, IP hashes, tokens, and internal operator advice.
- Legacy stored `github_rate_limited` errors are sanitized on read for public visitors without modifying persisted database records.

## Rate-Limit Cooldown & Quota Protection

- GitHub `429` and `403` rate-limit responses activate a temporary process-local public cooldown respecting `Retry-After` and `x-ratelimit-reset` using ceiling math.
- Locally blocked queued jobs return directly without extending the active cooldown.
- New public submissions during cooldown are rejected with HTTP `429` and `Retry-After` **before** inserting a `public_usage_events` row, consuming zero quota.
- Ordinary `403` permission errors do not trigger cooldown, and administrator operations are unaffected by public cooldown.

## Known Limitations

- Process-local cooldown storage resets on restart and is intended for single-worker deployments (`--workers 1`). Multi-worker scaling would require a shared store such as PostgreSQL or Redis.
- Static analyzers (Ruff, Bandit, ESLint) run in temporary directories with stripped environments, isolated config flags, and timeouts rather than OS-level kernel sandboxing.
