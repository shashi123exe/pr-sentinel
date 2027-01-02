# Local Development Guide

This guide covers running PR Sentinel locally using SQLite (default for development) or Docker Compose.

## Prerequisites

- Python 3.12+
- Node.js 22+ and npm
- Git
- Docker (optional, for containerized runs)

## 1. Clone the Repository

```bash
git clone https://github.com/shashi123exe/pr-sentinel.git
cd pr-sentinel
```

## 2. Backend Setup

Create a virtual environment, install development dependencies, and configure your local environment file:

```bash
cd backend
python -m venv .venv
```

Activate the virtual environment:

- **Windows (PowerShell):** `.\.venv\Scripts\Activate.ps1`
- **macOS / Linux:** `source .venv/bin/activate`

Install dependencies and copy the environment template:

```bash
pip install --upgrade pip
pip install -r requirements-dev.txt
cp ../.env.example .env
```

Start the FastAPI development server:

```bash
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

API health check: `http://127.0.0.1:8000/api/health`

## 3. Frontend Setup

In a second terminal:

```bash
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

Open `http://127.0.0.1:5173` in your browser. The Vite dev server proxies `/api` requests to the backend on port `8000`.

## 4. Environment Configuration

Copy `.env.example` rather than committing real credentials. Key variables:

| Variable | Purpose | Local Default |
| :--- | :--- | :--- |
| `DATABASE_URL` | SQLAlchemy database URL | `sqlite:///./pr_sentinel.db` |
| `PUBLIC_DEMO_MODE` | Enable anonymous public demo mode | `false` (private mode) |
| `PUBLIC_SUBMISSIONS_ENABLED` | Allow unauthenticated PR submissions in demo mode | `true` |
| `PUBLIC_AI_ENABLED` | Enable Gemini AI for public visitor reviews | `false` |
| `GITHUB_TOKEN` | Optional token for private/admin API requests | Empty |
| `PUBLIC_GITHUB_READ_TOKEN` | Optional distinct read-only token for public repo fetches | Empty |
| `APP_ACCESS_TOKEN` | Optional shared token for admin/private access | Empty |
| `GEMINI_API_KEY` | Optional Google Gemini key (unused when AI is disabled) | Empty |

`GITHUB_TOKEN` and `PUBLIC_GITHUB_READ_TOKEN` must be distinct values when both are set.

## 5. Docker Compose

```bash
docker compose build
docker compose up -d
```

The unified application is served on `http://localhost:8080`.
