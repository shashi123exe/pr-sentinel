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

PostgreSQL-specific integration tests skip automatically when `TEST_DATABASE_URL` is unset locally; they run without skipping in GitHub Actions against a real PostgreSQL container.

## Frontend Checks

Run from `frontend/`:

```bash
npm run lint
npm run build
npm test -- --run
```

## GitHub Actions CI

Defined in `.github/workflows/ci.yml`. Every push and pull request executes four jobs:

1. **Frontend Tests, Lint & Build** — Runs Oxlint, TypeScript + Vite production build, Vitest, and `npm audit`.
2. **Backend Tests & Security Checks** — Runs Ruff format/lint checks, Bandit static security scanning, and Pytest with coverage.
3. **PostgreSQL Integration Verification** — Starts a PostgreSQL service container and executes integration and migration tests.
4. **Docker Build & Compose Validation** — Validates Compose config, builds `Dockerfile.render`, checks container contents, and verifies startup health checks.

## Manual Diff & Secret Hygiene

Before opening a pull request:

```bash
git diff --check
```

Confirm no `.env` files, API tokens, cookies, or local SQLite database files are staged.
