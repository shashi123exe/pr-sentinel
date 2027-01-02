# Local Development Guide

PR Sentinel supports three environments:

1. **Local Python + Node (SQLite)** — fastest for everyday development.
2. **Docker Compose** — tests the multi-container backend + Nginx frontend stack locally.
3. **Production (Render + Neon PostgreSQL)** — covered in [PUBLIC_DEPLOYMENT.md](PUBLIC_DEPLOYMENT.md).

## Prerequisites

- Python 3.12+
- Node.js 22+ and npm
- Git
- Docker (optional, for Compose)

## 1. Local Python + Node Setup

```bash
git clone https://github.com/shashi123exe/pr-sentinel.git
cd pr-sentinel
```

### Backend (`backend/`)

```bash
cd backend
python -m venv .venv
```

Activate the virtual environment:

- **Windows (PowerShell):** `.\.venv\Scripts\Activate.ps1`
- **macOS / Linux:** `source .venv/bin/activate`

Install dependencies:

```bash
pip install --upgrade pip
pip install -r requirements-dev.txt
```

Create `backend/.env` for local development. Note that `.env.example` contains Docker-oriented defaults (`sqlite:////app/data/pr_sentinel.db` and port `8080`), so use these local values instead:

```env
DATABASE_URL=sqlite:///./pr_sentinel.db
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
LOG_LEVEL=INFO
```

Start the FastAPI backend on port `8000`:

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Verify health: `http://127.0.0.1:8000/api/health`

### Frontend (`frontend/`)

In a separate terminal:

```bash
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --port 5173
```

Open `http://127.0.0.1:5173`. The Vite dev server proxies `/api` requests to `http://127.0.0.1:8000`.

### Optional Backend ESLint Tooling

For local JavaScript/TypeScript static analysis:

```bash
cd backend/tools/eslint
npm ci
```

## 2. Optional Environment Variables

| Variable | Purpose | Local Default |
| :--- | :--- | :--- |
| `PUBLIC_DEMO_MODE` | Enable anonymous public demo mode | `false` |
| `PUBLIC_SUBMISSIONS_ENABLED` | Allow unauthenticated PR submissions in demo mode | `true` |
| `PUBLIC_AI_ENABLED` | Enable Gemini AI for public visitor reviews | `false` |
| `GITHUB_TOKEN` | Optional token for private/admin GitHub requests | Empty |
| `PUBLIC_GITHUB_READ_TOKEN` | Optional distinct read-only token for public repo fetches | Empty |
| `APP_ACCESS_TOKEN` | Optional shared token for admin/private access | Empty |
| `GEMINI_API_KEY` | Optional Google Gemini key (unused when AI is disabled) | Empty |

When both `GITHUB_TOKEN` and `PUBLIC_GITHUB_READ_TOKEN` are set, they must be distinct values.

## 3. Docker Compose Development

`docker-compose.yml` reads optional variables from `./backend/.env`, sets `DATABASE_URL=sqlite:////app/data/pr_sentinel.db` inside a persistent volume, runs the backend internally on port `8000`, and publishes the Nginx frontend on port **`8080`**:

```bash
docker compose build
docker compose up -d
```

Open `http://localhost:8080`. Stop with `docker compose down`.
