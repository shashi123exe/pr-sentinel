# Testing & Continuous Integration

PR Sentinel verifies backend logic, frontend behavior, PostgreSQL compatibility, and Docker container packaging.

## Backend Checks

Run from `backend/` with the virtual environment activated:

```bash
ruff format --check .
ruff check .
bandit -r app -q
pytest -q
```

PostgreSQL-specific integration tests skip automatically when `TEST_DATABASE_URL` is unset locally; they run against a live PostgreSQL 16 container in GitHub Actions.

## Frontend Checks

Run from `frontend/`:

```bash
npm ci
npm run lint
npm run build
npm test -- --run
npm audit --omit=dev
```

## GitHub Actions CI

Defined in `.github/workflows/ci.yml`, triggered on `push` and `pull_request` targeting **`main`** (read-only `contents: read` permissions):

1. **Backend Tests & Security Checks** — Installs isolated `backend/tools/eslint` deps (`npm ci`) and Python dev deps, then runs Ruff format check, Ruff lint, Bandit scan, and Pytest with coverage.
2. **Frontend Tests, Lint & Build** — Runs `npm ci`, Oxlint, TypeScript + Vite production build, Vitest, and `npm audit --omit=dev`.
3. **PostgreSQL Integration Verification** — Starts a disposable `postgres:16-alpine` service container and executes integration and migration tests with `REQUIRE_PRODUCTION_SAFEGUARDS=true`.
4. **Docker Build & Compose Validation** *(depends on jobs 1–3 via `needs: [backend, frontend, postgres]`)* — Runs `docker compose config`, builds Compose images, builds `Dockerfile.render`, validates container contents, checks safeguard rejection of missing PostgreSQL, and runs a startup health check against a disposable PostgreSQL container.

## Local Hygiene Before Opening a PR

```bash
git diff --check
```

Confirm no `.env` files, API tokens, cookies, or local SQLite database files are staged.
