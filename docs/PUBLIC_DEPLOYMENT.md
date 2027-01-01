# PR Sentinel — Controlled Public Deployment Guide

This guide covers deploying PR Sentinel on Render Free Tier with Neon Free PostgreSQL in **static-analysis-only public mode** (`PUBLIC_AI_ENABLED=false`). Application code defaults remain private (`PUBLIC_DEMO_MODE=false`).

## Required Environment Variables (Set in Render Dashboard)

| Variable | Type | Required | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | Secret | **Yes** | Neon PostgreSQL connection URL (`sslmode=require`). Automatically normalized to `postgresql+psycopg://`. Do **not** rely on ephemeral SQLite disk on Render Free Tier. |
| `APP_ACCESS_TOKEN` | Secret | **Yes** | Strong random administrator token protecting `/api/settings`, deletion, publication, and full review management. |
| `PUBLIC_SESSION_SECRET` | Secret | **Yes** | Strong random HMAC secret for signing anonymous visitor session cookies. |
| `CORS_ORIGINS` | Non-secret | **Yes** | Exact deployed HTTPS origin (e.g., `https://<service>.onrender.com`). |
| `GITHUB_TOKEN` | Secret | Optional | Not used for public visitor fetches (which remain unauthenticated). |
| `GEMINI_API_KEY` | Secret | Optional | Leave empty while `PUBLIC_AI_ENABLED=false`. |
| `GEMINI_MODEL` | Non-secret | Optional | Leave empty unless admin-only AI is configured. |

## Non-Secret Blueprint Defaults (`render.yaml`)

- `SERVE_FRONTEND=true`
- `PUBLIC_DEMO_MODE=true`
- `PUBLIC_SUBMISSIONS_ENABLED=true`
- `PUBLIC_AI_ENABLED=false`
- `PUBLIC_MAX_REVIEWS_PER_DAY=5`
- `PUBLIC_MAX_REVIEWS_PER_VISITOR_PER_DAY=2`
- `PUBLIC_MAX_REVIEWS_PER_IP_PER_DAY=3`
- `PUBLIC_MAX_CONCURRENT_REVIEWS=1`
- `PUBLIC_MAX_PENDING_REVIEWS=2`
- `PUBLIC_MAX_FILES=15`
- `PUBLIC_MAX_DIFF_BYTES=100000`
- `PUBLIC_COOKIE_SECURE=true`
- `MAX_REVIEWS_PER_DAY=20`
- `LOG_LEVEL=INFO`

## Safe Deployment Sequence

1. Provision a Neon Free PostgreSQL database and copy its pooled/direct TLS connection string (`sslmode=require`).
2. Create or connect the Render Web Service using `render.yaml` (`plan: free`, `numInstances: 1`, `--workers 1`, health check `/api/health`).
3. Configure `DATABASE_URL`, `APP_ACCESS_TOKEN`, `PUBLIC_SESSION_SECRET`, and `CORS_ORIGINS` in the Render Dashboard before starting public traffic.
4. Confirm startup logs show schema initialization/migrations against PostgreSQL (not SQLite).
5. Verify `/api/health` returns `200`, `/api/capabilities` reports `public_demo_mode: true` and `ai_review_available: false`, and anonymous `/api/settings` returns `401`.
6. Sign in as administrator, run one safe synthetic/public PR review, verify it, and explicitly publish it as an example if desired.

## Quota & Operational Behavior

- **Public vs General limits:** `PUBLIC_MAX_REVIEWS_PER_*` enforce the append-only `public_usage_events` ledger for anonymous visitors over a rolling 24-hour window. `MAX_REVIEWS_PER_DAY` bounds total reviews (including admin reviews).
- **Zero-cost reads:** Opening the workspace, History, published examples, and `/api/capabilities` never consumes quota.
- **Failures:** Accepted public submissions retain their usage-ledger event even if downstream fetching/analysis fails, preventing retry-amplification abuse.

## Quick Controls & Rollback

- **Disable public submissions while keeping published examples readable:**
  Set `PUBLIC_SUBMISSIONS_ENABLED=false` in Render Dashboard and redeploy/restart. Existing published examples remain browsable.
- **Revert to private deployment:**
  Set `PUBLIC_DEMO_MODE=false` in Render Dashboard and restart. All `/api/*` endpoints require `APP_ACCESS_TOKEN` again.
- **Rollback:**
  In Render Dashboard, roll back to the previous deploy snapshot. Schema migrations are additive and backward-compatible.
