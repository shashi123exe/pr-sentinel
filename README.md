# PR Sentinel

Review GitHub pull requests and catch code quality and security issues directly in changed code.

PR Sentinel combines static analysis, line-level findings, and an interactive diff viewer in a single review workspace. Public reviews currently run **static analysis only**.

[Live Demo](https://pr-sentinel-btyl.onrender.com/) · [Published Example](https://pr-sentinel-btyl.onrender.com/reviews/63fa63b7-c290-42cb-ab37-832df978c1a0) · [Demo Pull Request](https://github.com/shashi123exe/pr-sentinel-demo/pull/1) · [Architecture](docs/ARCHITECTURE.md)

[![CI](https://github.com/shashi123exe/pr-sentinel/actions/workflows/ci.yml/badge.svg)](https://github.com/shashi123exe/pr-sentinel/actions/workflows/ci.yml)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?logo=fastapi&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-Frontend-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![PR Sentinel homepage with pull request submission bar and published example review in dark mode](docs/assets/screenshots/homepage-dark.png)

---

## Try It Yourself

1. Open the [live application](https://pr-sentinel-btyl.onrender.com/). No login is required.
2. Explore the [published example review](https://pr-sentinel-btyl.onrender.com/reviews/63fa63b7-c290-42cb-ab37-832df978c1a0) generated from [`shashi123exe/pr-sentinel-demo#1`](https://github.com/shashi123exe/pr-sentinel-demo/pull/1). Opening published examples consumes **no review quota**.
3. Submit an eligible public GitHub pull request URL to run a live static analysis review.

### Current Public Limits

| Limit | Value |
| :--- | :--- |
| Analysis mode | Static analysis only (`PUBLIC_AI_ENABLED=false`) |
| Max files per PR | 15 |
| Max diff size | 100 KB |
| Global rolling 24h cap | 5 reviews |
| Per-visitor rolling 24h cap | 2 reviews |
| Per-IP rolling 24h cap | 3 reviews |
| Hosting tier | Render Free (may take 30–60s to wake after idle) |

---

## Key Features

- **Public GitHub PR Analysis:** Validates PR URLs and checks explicit public repository visibility on both base and head repositories before fetching changed files.
- **Changed-Code Analysis:** Parses unified diffs into structured hunks, skipping binaries, lockfiles, and oversized files.
- **Static Analyzers:** Runs Ruff and Bandit (and ESLint when analyzing supported JavaScript/TypeScript files) in temporary directories with stripped environments and timeouts.
- **Focused Findings Workspace:** Master-detail view with severity/category/tool filters, inline code formatting, concise rule guidance, prose-vs-code suggestion rendering, and copy support.
- **Unified Diff & Inline Annotations:** Line-level finding cards rendered directly inside the Files changed diff view.
- **Technical Provenance:** Expandable details preserving original tool titles, diagnostics, rule IDs, and fingerprints.
- **Visitor Isolation:** Anonymous visitors receive `HttpOnly` session cookies and can view only their own submissions plus explicitly published examples. Admin actions require `APP_ACCESS_TOKEN`.
- **Rate-Limit Protection:** Tracks GitHub `429`/`403` rate limits via `Retry-After` and `x-ratelimit-reset`, rejects new public submissions during cooldown without consuming quota, and recovers automatically when cooldown expires.
- **Responsive Dark & Light Themes:** Works cleanly from wide desktop monitors (`1920px`) down to narrow mobile screens (`320px`).

---

## Product Walkthrough

### Findings Workspace

Split master-detail view displaying verified diff context, inline code badges, concise rule guidance, and readable prose suggestions.

[![Findings workspace showing Ruff F401 with inline code formatting and prose suggestion](docs/assets/screenshots/findings-workspace.png)](docs/assets/screenshots/findings-workspace.png)

### Unified Diff with Inline Annotations

Inspect every changed file with inline finding cards anchored directly to matching diff lines.

[![Files changed tab with unified diff and inline Ruff F401 and F841 annotations](docs/assets/screenshots/files-changed-diff.png)](docs/assets/screenshots/files-changed-diff.png)

<details>
<summary><strong>More screenshots (Technical details drawer, Light theme, Mobile views)</strong></summary>

<br>

#### Technical Details Drawer
Preserves original tool titles, original diagnostics, rule IDs, fingerprints, and read-only status for public visitors.

[![Technical details drawer showing rule metadata, original title, and original diagnostic](docs/assets/screenshots/technical-details-drawer.png)](docs/assets/screenshots/technical-details-drawer.png)

#### Light Theme (1440px Desktop)

[![Homepage in light theme showing published example review](docs/assets/screenshots/homepage-light.png)](docs/assets/screenshots/homepage-light.png)

#### Mobile Homepage (390px)

<p>
  <a href="docs/assets/screenshots/mobile-homepage.png">
    <img src="docs/assets/screenshots/mobile-homepage.png" alt="Mobile homepage at 390px width" width="320">
  </a>
</p>

<details>
<summary><strong>Mobile Files changed diff (320px — tall capture)</strong></summary>

<br>

<p>
  <a href="docs/assets/screenshots/mobile-files-320.png">
    <img src="docs/assets/screenshots/mobile-files-320.png" alt="Mobile files changed diff at 320px width with compact Files tab" width="300">
  </a>
</p>

</details>

</details>

---

## System Architecture

The production container (`Dockerfile.render`) serves both the compiled React SPA and the FastAPI backend on Render's `PORT` (default `10000`). Local development runs Vite on `5173` and FastAPI on `8000`.

```mermaid
flowchart TD
    Browser["Browser (React 19 + TypeScript SPA)"]
    API["FastAPI REST API & SPA Mount<br/>(Render PORT / local 8000)"]
    Auth["Auth & Cooldown Guards<br/>(Admin Token, Visitor Session, Rate Limit)"]
    Graph["LangGraph StateGraph<br/>(BackgroundTasks Executor)"]
    GH["GitHub REST API<br/>(api.github.com)"]
    Tools["Static Analyzers<br/>(Ruff, Bandit, ESLint)"]
    AI["Google Gemini<br/>(optional, disabled publicly)"]
    DB[("PostgreSQL (Neon)<br/>or SQLite (local dev)")]

    Browser -->|"HTTPS /api/*"| API
    API --> Auth
    Auth --> Graph
    API <--> DB
    Graph -->|"Public: PUBLIC_GITHUB_READ_TOKEN<br/>Private: GITHUB_TOKEN"| GH
    Graph --> Tools
    Graph -.->|"PUBLIC_AI_ENABLED=false"| AI
    Graph --> DB
```

The dashed edge marks the optional AI stage. In the public deployment (`PUBLIC_AI_ENABLED=false`), `ai_review` performs zero model calls and sends deterministic static findings directly to validation and persistence.

For full component details and design trade-offs, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Review Processing Pipeline

Defined in `backend/app/graph/builder.py` as a compiled LangGraph `StateGraph`:

1. **`fetch_pr`** — Validates the PR URL, checks public cooldown state, retrieves PR metadata, and verifies explicit public repository visibility for public visitor requests before fetching changed files.
2. **`process_diff`** — Parses unified diffs into structured hunks, skips unsupported/binary/oversized files, and enforces file and diff-byte caps.
3. **`static_analysis`** — Fetches changed file contents and executes Ruff, Bandit, and (where supported) ESLint inside temporary directories with stripped environments and timeouts.
4. **`retrieve_context`** — Extracts surrounding symbol context using deterministic AST/keyword retrieval.
5. **`ai_review`** — Optional Google Gemini stage with structured Pydantic output schemas and bounded fallback; skipped with zero requests when `PUBLIC_AI_ENABLED=false`.
6. **`validate_findings`** — Verifies file membership, line-range overlap, and verbatim evidence matching, then deduplicates overlapping findings by fingerprint.
7. **`persist_results`** — Commits review metadata, changed files, findings, and usage telemetry. Any stage returning `failed=True` routes conditionally to `fail_review`.

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | React 19, TypeScript, Vite, Lucide React |
| Backend | Python 3.12, FastAPI, Uvicorn, Pydantic v2, SlowAPI |
| Orchestration | LangGraph (`StateGraph`), FastAPI `BackgroundTasks` |
| Static Analysis | Ruff, Bandit, ESLint (isolated subprocesses) |
| Optional AI | Google GenAI SDK (`gemini-3.8-flash` / `gemini-3.6-flash`, disabled publicly) |
| Database | Neon PostgreSQL (production), SQLite (local dev), SQLAlchemy 2.0, Psycopg 3 |
| Testing | Pytest, Vitest, Testing Library, Oxlint, Ruff, Bandit |
| Infrastructure | Multi-stage Docker (`Dockerfile.render`), Render Free Web Service, GitHub Actions CI |

---

## Key Engineering Decisions

- **Public/admin credential separation:** Public visitor fetches use only optional `PUBLIC_GITHUB_READ_TOKEN` (fine-grained, public repositories read-only) and never fall back to `GITHUB_TOKEN`. Identical non-empty values are rejected with `hide_input_in_errors=True`, which suppresses raw input values in formatted validation errors.
- **Fail-closed visibility checks:** `PRMetadata.is_private` defaults to `None`. Public mode requires explicit boolean `private=False` and unambiguous public metadata on **both** base and head repositories before fetching file lists.
- **Cooldown without self-extension:** Respects `Retry-After` and `x-ratelimit-reset` using ceiling math; locally blocked queued jobs return directly without extending active cooldown. New public submissions during cooldown are rejected before inserting usage-ledger rows.
- **Append-only quota ledger:** `public_usage_events` tracks rolling 24-hour global, visitor, and hashed-IP caps separately from read-only browsing.
- **Consistent example validation:** Frontend validation (`validateExampleDetails`) rejects malformed/contradictory counts and uses `Promise.allSettled` so transient errors never mask a `401`/`403`/`404` revocation.
- **Safe inline formatting:** Finding titles, explanations, and prose suggestions render paired backticks as React `<code>` elements—never `dangerouslySetInnerHTML`.

---

## Local Development

### Local Python + Node (SQLite)

```bash
git clone https://github.com/shashi123exe/pr-sentinel.git
cd pr-sentinel
```

**Backend** (from `backend/`):

```bash
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
# macOS / Linux:      source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements-dev.txt
```

Create `backend/.env` with local development values (`.env.example` uses Docker paths by default):

```env
DATABASE_URL=sqlite:///./pr_sentinel.db
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
```

Start the API server on port `8000`:

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

**Frontend** (from `frontend/`):

```bash
npm ci
npm run dev -- --host 127.0.0.1 --port 5173
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for Docker Compose (`http://localhost:8080`) and full environment details.

---

## Testing & Continuous Integration

GitHub Actions (`.github/workflows/ci.yml`) runs on `push` and `pull_request` targeting `main` with four jobs:

- **Backend Tests & Security Checks** — Ruff format check, Ruff lint, Bandit scan, Pytest with coverage.
- **Frontend Tests, Lint & Build** — `npm ci`, Oxlint, TypeScript + Vite build, Vitest, and `npm audit --omit=dev`.
- **PostgreSQL Integration Verification** — Disposable PostgreSQL 16 container running integration and migration tests.
- **Docker Build & Compose Validation** *(depends on the three jobs above)* — Validates Compose, builds `Dockerfile.render`, verifies container contents, and runs startup health checks.

See [docs/TESTING.md](docs/TESTING.md) for exact local commands.

---

## Deployment

Production runs on Render Free Tier as a single unified Docker web service (`Dockerfile.render`, listening on `PORT`, default `10000`) connected to Neon Free Serverless PostgreSQL. Startup fails fast when `REQUIRE_PRODUCTION_SAFEGUARDS=true` if required PostgreSQL/auth settings are missing.

See [docs/PUBLIC_DEPLOYMENT.md](docs/PUBLIC_DEPLOYMENT.md) for configuration, token setup, rotation, and rollback.

---

## Limitations & Future Work

**Current limitations:**
- Public demo runs static analysis only (`PUBLIC_AI_ENABLED=false` disables Gemini AI for public visitor reviews).
- Render Free Tier sleeps after ~15 minutes of inactivity (30–60s cold start).
- GitHub cooldown state is stored in process memory for single-worker deployment (`--workers 1`). Multi-worker scaling would need a shared store such as PostgreSQL or Redis.
- Static analyzers run in temporary directories with stripped environments and timeouts rather than OS-level kernel sandboxing.

**Potential future work:**
- Distributed cooldown tracking for multi-worker deployments.
- Broader static analysis coverage across additional languages.
- Optional per-user authenticated workspaces.

---

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Local Development](docs/DEVELOPMENT.md)
- [Testing & CI](docs/TESTING.md)
- [Security & Privacy](docs/SECURITY_AND_PRIVACY.md)
- [Public Deployment Guide](docs/PUBLIC_DEPLOYMENT.md)
- [Contributing](CONTRIBUTING.md)

---

## Author & License

Maintained by [shashi123exe](https://github.com/shashi123exe). Licensed under the [MIT License](LICENSE).
