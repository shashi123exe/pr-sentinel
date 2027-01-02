# PR Sentinel

**Verifiable GitHub pull request code review combining deterministic static analysis, stateful LangGraph orchestration, and optional AI review.**

[Live Demo](https://pr-sentinel-btyl.onrender.com/) · [Published Example](https://pr-sentinel-btyl.onrender.com/reviews/63fa63b7-c290-42cb-ab37-832df978c1a0) · [Demo Pull Request](https://github.com/shashi123exe/pr-sentinel-demo/pull/1) · [Architecture](docs/ARCHITECTURE.md)

[![CI](https://github.com/shashi123exe/pr-sentinel/actions/workflows/ci.yml/badge.svg)](https://github.com/shashi123exe/pr-sentinel/actions/workflows/ci.yml)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?logo=fastapi&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-Frontend-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

![PR Sentinel homepage showing the PR submission bar and live published example review in dark mode](docs/assets/screenshots/homepage-dark.png)

---

## What PR Sentinel Does

Manual pull request reviews take time, while unstructured AI chat prompts frequently invent line numbers, cite unmodified files, or bury real issues in noise.

PR Sentinel treats pull request review as an **ordered, verifiable pipeline**. It inspects changed code on a GitHub pull request, runs isolated static analyzers (Ruff and Bandit), anchors every finding to verified diff lines and file paths, persists results in PostgreSQL, and presents them in a focused developer interface with inline diff annotations and one-click triage.

An optional Google Gemini AI review stage with structured output schemas and verbatim evidence verification is implemented in the pipeline. The publicly deployed demo operates in **static-analysis-only mode** (`PUBLIC_AI_ENABLED=false`) to maintain predictable zero-cost operation.

---

## Try It Yourself

1. Open the [live application](https://pr-sentinel-btyl.onrender.com/). No login is required for public visitors.
2. Explore the [published example review](https://pr-sentinel-btyl.onrender.com/reviews/63fa63b7-c290-42cb-ab37-832df978c1a0) generated from [`shashi123exe/pr-sentinel-demo#1`](https://github.com/shashi123exe/pr-sentinel-demo/pull/1). Opening published examples consumes **zero review quota**.
3. Submit any small, eligible public GitHub pull request URL to run a live static analysis review.

### Current Public Demo Limits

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

- **Public GitHub PR Analysis:** Validates GitHub PR URLs and verifies explicit public repository visibility on both base and head repositories before fetching changed files.
- **Changed-Code Analysis:** Parses unified diff patches into structured hunks, filtering unsupported files, lockfiles, binaries, and oversized diffs.
- **Deterministic Static Analyzers:** Executes Ruff and Bandit in temporary directories via subprocesses with stripped environments, isolated config flags, and timeouts.
- **Findings Workspace:** Master-detail view with severity/category/tool filters, rule badges, inline code formatting, concise rule guidance, prose-vs-code suggestion rendering, and copy support.
- **Unified Diff & Inline Annotations:** Side-by-side line context inside the Files changed tab with inline finding cards and direct jump navigation.
- **Technical Details & Provenance:** Expandable drawer preserving raw tool diagnostics, rule IDs, fingerprints, source metadata, and verified line links.
- **Visitor Isolation & Privacy:** Anonymous visitors receive `HttpOnly` session cookies and can view only their own submissions plus explicitly published examples. Administrative actions require `APP_ACCESS_TOKEN`.
- **Rate-Limit Cooldown Protection:** Tracks GitHub `429` / `403` rate limits using `Retry-After` and `x-ratelimit-reset`, rejects new public submissions during cooldown without consuming quota, and recovers automatically in the UI when the deadline expires.
- **Responsive Dark & Light Themes:** Verified across desktop (`1920px`, `1440px`, `1280px`), tablet (`768px`), and mobile (`430px`, `390px`, `360px`, `320px`) with zero page-level horizontal overflow.

---

## Product Walkthrough

### Findings Workspace

Split master-detail view with duplicate rule-prefix suppression, inline code badges, concise explanations, verified diff context, and readable prose suggestions.

![PR Sentinel findings workspace showing Ruff F401 with inline code formatting and prose suggestion](docs/assets/screenshots/findings-workspace.png)

### Unified Diff with Inline Annotations

Inspect every changed file with inline finding cards anchored directly to their matching diff lines.

![Files changed tab displaying unified diff and inline Ruff F401 and F841 annotations](docs/assets/screenshots/files-changed-diff.png)

### Technical Details Drawer

Full diagnostic provenance including original tool title, original diagnostic text, rule ID, fingerprint, and read-only enforcement for public visitors.

![Technical details drawer showing rule metadata, original title, original diagnostic, and read-only badge](docs/assets/screenshots/technical-details-drawer.png)

### Light Theme & Mobile Experience

| Light Theme (1440px) | Mobile Homepage (390px) | Mobile Diff (320px) |
| :---: | :---: | :---: |
| ![Homepage in light theme](docs/assets/screenshots/homepage-light.png) | ![Mobile homepage at 390px](docs/assets/screenshots/mobile-homepage.png) | ![Mobile files changed diff at 320px with compact Files tab](docs/assets/screenshots/mobile-files-320.png) |

---

## System Architecture

```mermaid
flowchart TD
    subgraph Client["React 19 + TypeScript SPA"]
        UI["Workspace, History & Review Views"]
        Diff["DiffViewer & Inline Annotations"]
        Drawer["FindingDetailDrawer"]
        UI --> Diff
        UI --> Drawer
    end

    subgraph Server["FastAPI Unified Container (Port 8000)"]
        API["REST API (/api/*)"]
        SPA["Static SPA Mount (SERVE_FRONTEND=true)"]
        Auth["Admin Token & Visitor Session Auth"]
        Cooldown["Public GitHub Cooldown Guard"]
        BG["BackgroundTasks Executor"]
        API --> Auth --> Cooldown --> BG
    end

    subgraph Graph["LangGraph Review Pipeline"]
        S1["1. fetch_pr"] --> S2["2. process_diff"]
        S2 --> S3["3. static_analysis"]
        S3 --> S4["4. retrieve_context"]
        S4 --> S5["5. ai_review (optional)"]
        S5 --> S6["6. validate_findings"]
        S6 --> S7["7. persist_results"]
    end

    subgraph External["External Services & Tools"]
        GH["GitHub REST API (api.github.com)"]
        Analyzers["Ruff & Bandit Subprocesses"]
        Gemini["Google Gemini (disabled in public demo)"]
        PG[("Neon PostgreSQL (SQLAlchemy 2 + Psycopg 3)")]
    end

    Client -->|HTTPS| Server
    Server --> SPA
    BG --> Graph
    S1 -->|PUBLIC_GITHUB_READ_TOKEN / GITHUB_TOKEN| GH
    S3 --> Analyzers
    S4 -->|Context Files| GH
    S5 -.->|Optional / Admin-configured| Gemini
    S7 --> PG
    API --> PG
```

The dashed edge indicates the optional AI path. In the public deployment (`PUBLIC_AI_ENABLED=false`), `ai_review` records zero AI requests and routes deterministic static findings directly to validation and persistence.

For deeper component details and trade-offs, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Review Processing Pipeline

Defined in `backend/app/graph/builder.py` as a compiled LangGraph `StateGraph`:

1. **`fetch_pr`** — Parses the PR URL, checks public cooldown state, fetches metadata and changed files from `api.github.com`, and enforces unambiguous public repository visibility for public visitor requests.
2. **`process_diff`** — Parses unified diffs into structured hunks, filters ineligible or oversized files, and enforces file and diff-byte caps.
3. **`static_analysis`** — Fetches changed file contents and executes Ruff and Bandit inside temporary directories with stripped environments and timeouts.
4. **`retrieve_context`** — Extracts surrounding symbol context via deterministic keyword/AST retrieval (no vector database required).
5. **`ai_review`** — When enabled, invokes Google Gemini with structured Pydantic schemas and bounded fallback; in public static-only mode, skips cleanly with zero model calls.
6. **`validate_findings`** — Verifies file membership, line-range overlap, and verbatim evidence matching, then deduplicates overlapping findings by fingerprint.
7. **`persist_results`** — Commits review metadata, changed files, findings, and telemetry to PostgreSQL (or SQLite in local dev). Any stage failure routes cleanly to `fail_review`.

---

## Technology Stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | React 19, TypeScript, Vite, Lucide React, CSS custom properties |
| Backend | Python 3.12, FastAPI, Uvicorn, Pydantic v2, SlowAPI |
| Orchestration | LangGraph (`StateGraph`), FastAPI `BackgroundTasks` |
| Static Analysis | Ruff, Bandit (isolated subprocesses) |
| Optional AI | Google GenAI SDK (`gemini-3.8-flash` / `gemini-3.6-flash`, disabled publicly) |
| Database | Neon Serverless PostgreSQL (production), SQLite (local dev), SQLAlchemy 2.0, Psycopg 3 |
| Testing | Pytest, Vitest, Testing Library, Oxlint, Ruff, Bandit |
| Infrastructure | Docker (multi-stage `Dockerfile.render`), Render Free Web Service, GitHub Actions CI |

---

## Key Engineering Decisions

- **Public/admin credential isolation:** Public visitor fetches use only an optional dedicated `PUBLIC_GITHUB_READ_TOKEN` (fine-grained, public repositories read-only). Configuration validation rejects identical non-empty `GITHUB_TOKEN` and `PUBLIC_GITHUB_READ_TOKEN` values with `hide_input_in_errors=True` so validation errors never leak secrets. Public requests never fall back to `GITHUB_TOKEN`.
- **Fail-closed repository visibility:** `PRMetadata.is_private` defaults to `None` (unknown). Public mode requires explicit boolean `private=False` and unambiguous public metadata on **both** base and head repositories before fetching file lists.
- **Rate-limit cooldown without self-extension:** Respects `Retry-After` and `x-ratelimit-reset` using ceiling math and prevents locally blocked queued jobs from extending an active cooldown. New public submissions are rejected before inserting usage-ledger rows.
- **Append-only quota ledger:** `public_usage_events` tracks rolling 24-hour global, visitor, and IP caps independently of UI reads.
- **Consistent example validation:** The frontend validates example detail responses (`validateExampleDetails`) and coordinates concurrent rejections with `Promise.allSettled` so a transient error never masks a `401`/`403`/`404` revocation.
- **Pure-React safe rendering:** Finding titles, explanations, and prose suggestions render paired backticks as `<code>` elements via pure React nodes—never `dangerouslySetInnerHTML`.

More details in [docs/SECURITY_AND_PRIVACY.md](docs/SECURITY_AND_PRIVACY.md).

---

## Local Development

```bash
git clone https://github.com/shashi123exe/pr-sentinel.git
cd pr-sentinel
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for complete backend, frontend, environment variable, and Docker Compose setup instructions.

Quick summary:

```bash
# Backend (from backend/)
python -m venv .venv
# Activate .venv, then:
pip install -r requirements-dev.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload

# Frontend (from frontend/)
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

---

## Testing & Continuous Integration

Every push and pull request runs four required GitHub Actions jobs (`.github/workflows/ci.yml`):

- **Frontend Tests, Lint & Build** — Oxlint, TypeScript + Vite production build, Vitest suite, and `npm audit`.
- **Backend Tests & Security Checks** — Ruff format check, Ruff lint, Bandit security scan, and Pytest with coverage.
- **PostgreSQL Integration Verification** — Live PostgreSQL container running integration and migration tests.
- **Docker Build & Compose Validation** — Builds `Dockerfile.render`, validates container contents, and runs startup health checks.

See [docs/TESTING.md](docs/TESTING.md) for exact local commands.

---

## Deployment

PR Sentinel runs as a single unified Docker web service (`Dockerfile.render`) on Render Free Tier connected to Neon Free Serverless PostgreSQL. Production safeguards fail startup fast when `REQUIRE_PRODUCTION_SAFEGUARDS=true` if PostgreSQL `DATABASE_URL`, `APP_ACCESS_TOKEN`, or `PUBLIC_SESSION_SECRET` are missing.

See [docs/PUBLIC_DEPLOYMENT.md](docs/PUBLIC_DEPLOYMENT.md) for environment variables, token setup, rotation, and rollback procedures.

---

## Limitations & Future Work

**Current limitations:**
- Public demo runs static analysis only; Gemini AI review is disabled in public mode.
- Render Free Tier spins down after ~15 minutes of inactivity (30–60s cold start).
- GitHub cooldown state is stored in process memory, suited to the single-worker Render Free deployment (`--workers 1`). Multi-worker scaling would require a shared store such as PostgreSQL or Redis.
- Static analysis currently targets Python (Ruff and Bandit); JavaScript/TypeScript ESLint integration is optional/sandboxed.

**Potential future work:**
- Shared distributed cooldown tracking for multi-worker deployments.
- Expanded static analyzer coverage for additional languages.
- Optional authenticated per-user workspaces with bring-your-own API keys.

---

## Documentation Index

- [Architecture](docs/ARCHITECTURE.md)
- [Local Development](docs/DEVELOPMENT.md)
- [Testing & CI](docs/TESTING.md)
- [Security & Privacy](docs/SECURITY_AND_PRIVACY.md)
- [Public Deployment Guide](docs/PUBLIC_DEPLOYMENT.md)
- [Contributing](CONTRIBUTING.md)

---

## Author & License

Maintained by [shashi123exe](https://github.com/shashi123exe).

Licensed under the [MIT License](LICENSE).
