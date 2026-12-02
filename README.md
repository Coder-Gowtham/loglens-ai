# LogLens AI

**AI-powered log monitoring and analysis.** Send your application logs to LogLens and get, for every log, an AI-generated **severity**, **category**, **summary**, **likely root cause** and **suggested fix**. Then search, filter and re-analyse them in a clean React dashboard.

![LogLens AI dashboard](docs/screenshots/dashboard-v2.png)

---

## Table of contents

- [Features](#features)
- [Screenshots](#screenshots)
- [How it works](#how-it-works)
- [Tech stack](#tech-stack)
- [Installation](#installation)
  - [Prerequisites](#prerequisites)
  - [Option A: Docker (recommended)](#option-a-docker-recommended)
  - [Option B: Local development](#option-b-local-development)
- [Using LogLens](#using-loglens)
- [API overview](#api-overview)
- [Project structure](#project-structure)
- [Documentation](#documentation)
- [License](#license)

---

## Features

- **AI log analysis.** OpenAI (`gpt-4.1-mini`) returns structured JSON (severity `low`/`medium`/`high`, category, summary, possible cause, suggested fix and a confidence score), validated with Zod before it's saved.
- **Live updates.** Results appear the moment analysis finishes, pushed to the browser with Server-Sent Events over Redis pub/sub. There's no polling.
- **Lower AI cost.** Repeats of an error you've already seen reuse the earlier analysis instantly; logs are fingerprinted with IDs, numbers and timestamps removed. Info logs are only analysed on request, and huge stack traces are trimmed before they're sent.
- **Background processing.** A BullMQ queue on Redis and a worker that analyses several logs in parallel, with a rate limiter to stay within OpenAI limits. Jobs retry 3 times with exponential backoff, and a log moves through `pending` → `processing` → `completed` / `failed`.
- **Triage-first dashboard.** Severity tabs with live counts, search, and log rows you can scan at a glance (severity, source, level, time). Expand a row for the full message, the AI's likely cause and suggested fix (one click to copy), re-analysis and delete. Works with the keyboard and on mobile.
- **Connect an app in a minute.** The project's API key and a ready-to-run `curl` request are one click away in the app bar.
- **Projects and API keys.** Organise logs by project. Each project has an API key, so other services can send logs with `POST /ingest/logs` without signing in.
- **Multi-tenant and secure.** JWT authentication, bcrypt password hashing, per-user data isolation, Zod validation, Helmet headers, CORS allow-list and rate limiting.
- **Fast.** Redis-cached log lists with per-user cache invalidation, PostgreSQL indexes (including a trigram index for search), and slim multi-stage Docker images.
- **One-command setup.** Docker Compose runs PostgreSQL, Redis, the API, the worker and the Nginx-served frontend.

---

## Screenshots

| An expanded log: full message, likely cause and suggested fix |
|----------------------|
| ![Expanded AI analysis](docs/screenshots/log-analysis-v2.png) |

| Sign in | Mobile |
|---------|--------|
| ![Sign-in page](docs/screenshots/login-v2.png) | <img src="docs/screenshots/mobile-v2.png" alt="Mobile dashboard" width="300"> |


---

## How it works

```mermaid
flowchart LR
  UI[React dashboard] -->|JWT| API[Express API]
  APP[Your services] -->|X-API-Key| API
  API --> PG[(PostgreSQL)]
  API -->|cache + enqueue| RD[(Redis)]
  RD --> W[BullMQ worker]
  W -->|structured JSON| OAI[OpenAI]
  W --> PG
  W -->|status events| RD
  API ==>|live updates SSE| UI
```

1. A log arrives from the dashboard or from `POST /ingest/logs`, and is stored with status `pending`.
2. The API adds an `analyze-log` job to the queue and responds straight away.
3. The worker sends the log message to OpenAI with a strict JSON schema, validates the reply and saves the analysis.
4. If the same error was analysed recently, the worker reuses that analysis instead of calling OpenAI.
5. Every status change is published on Redis pub/sub, and the API pushes it to the browser over Server-Sent Events, so the dashboard updates instantly.

---

## Tech stack

| Layer | Technologies |
|-------|--------------|
| Backend | Node.js 22, Express 5, TypeScript, Prisma 7, Zod, JWT, bcrypt |
| AI | OpenAI Responses API (`gpt-4.1-mini`) with JSON-schema structured output |
| Data | PostgreSQL 16, Redis 7 (ioredis) |
| Jobs | BullMQ |
| Frontend | React 19, TypeScript, Vite 8, React Router 7 |
| DevOps | Docker, Docker Compose, Nginx |

---

## Installation

### Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (running)
- An [OpenAI API key](https://platform.openai.com/api-keys)
- [Node.js 22+](https://nodejs.org/) (only for Option B)

> **Windows:** keep the project outside OneDrive-synced folders. Docker can't build from files that OneDrive manages.

### Option A: Docker (recommended)

**1. Clone the repository**

```bash
git clone <your-repo-url> loglens-ai
cd loglens-ai
```

**2. Create the backend environment file**

```bash
cp backend/.env.example backend/.env
```

Then edit `backend/.env` and set at least:

```dotenv
JWT_SECRET=<a long random string>
OPENAI_API_KEY=<your OpenAI key>
```

Leave the database and Redis settings as they are: Docker Compose supplies the right values for the containers.

**3. Build and start everything**

```bash
docker compose up --build -d
```

This starts PostgreSQL, Redis, the API, the worker and the frontend. Database migrations run automatically.

**4. Check it's running**

```bash
curl http://localhost:5000/health
# {"status":"ok", ... "checks":{"api":"ok","database":"ok","redis":"ok"}}
```

**5. Open the app** at **http://localhost:8080**, click **Create one** to register, and start submitting logs.

| Service | URL / port |
|---------|-----------|
| Frontend | http://localhost:8080 |
| API | http://localhost:5000 |
| PostgreSQL | `localhost:5433` |
| Redis | `localhost:6380` |

PostgreSQL and Redis use non-default host ports so they don't clash with other installations.

**Everyday commands**

```bash
docker compose up -d              # start
docker compose up -d --build      # start after code changes
docker compose logs -f backend worker
docker compose down               # stop (data is kept)
docker compose down -v            # stop and DELETE all data
```

### Option B: Local development

Hot reload for the API, worker and frontend, with only the databases in Docker.

```bash
# 1. Databases
docker compose up -d postgres redis

# 2. Environment files
cp backend/.env.example backend/.env      # set JWT_SECRET and OPENAI_API_KEY
cp frontend/.env.example frontend/.env

# 3. Backend
cd backend
npm install
npx prisma migrate deploy
npm run dev            # terminal 1: API on http://localhost:5000

# 4. Worker (from backend/)
npm run worker         # terminal 2

# 5. Frontend
cd ../frontend
npm install
npm run dev            # terminal 3: http://localhost:5173
```

All environment variables are explained in [docs/SETUP.md](docs/SETUP.md#3-environment-variables).

---

## Using LogLens

1. **Register** an account and sign in.
2. Name your first project (for example `checkout-api`). Add more later with **New project** in the top bar.
3. In **Add a log**, choose a **Level** (error and warning logs are analyzed automatically; info logs only when you click **Analyze now**), paste a log into **Message**, optionally add a **Source** like `order-service`, and click **Add log** (or press Ctrl + Enter).
4. The log appears at the top of the list and its analysis arrives live, with no refresh. Click the row to read the likely cause and suggested fix.
5. Use the severity tabs (**High**, **Medium**, **Low**, **Not analyzed**) and search to triage. Expanded rows have **Analyze again** and **Delete log**.
6. To send logs from code, click **Connect an app** for the project's API key and an example request.

**Sending logs from your own services**

Each project has an API key (returned by `GET /projects`):

```bash
curl -X POST http://localhost:5000/ingest/logs \
  -H "Content-Type: application/json" \
  -H "X-API-Key: <project-api-key>" \
  -d '{"projectId":"<project-id>","level":"error","source":"checkout","message":"TypeError: Cannot read properties of undefined (reading '\''price'\'')"}'
```

---

## API overview

| Method | Endpoint | Auth | Purpose |
|--------|----------|------|---------|
| GET | `/health` | none | API, database and Redis health |
| POST | `/auth/register` · `/auth/login` | none | Create an account / sign in (returns a JWT) |
| GET | `/auth/me` | JWT | Current user |
| GET / POST | `/projects` | JWT | List / create projects |
| GET | `/projects/:id` | JWT | Project details (including API key) |
| GET / POST | `/logs` | JWT | List (`page`, `limit`, `search`, `severity`, `status`, `projectId`) / create logs |
| GET | `/logs/stats` | JWT | Counts per severity and status (`projectId`) |
| GET / PATCH / DELETE | `/logs/:id` | JWT | Read / update / delete a log |
| POST | `/logs/:id/reanalyze` | JWT | Run the AI analysis again (or analyse a skipped info log) |
| GET | `/events` | JWT | Live log status updates (Server-Sent Events) |
| POST | `/ingest/logs` | `X-API-Key` | Send a log from another service |

Full request and response details: [docs/TECHNICAL.md](docs/TECHNICAL.md#8-api-reference).

---

## Project structure

```text
loglens-ai/
├── backend/                 # Express API + BullMQ worker (TypeScript)
│   ├── prisma/              # schema and migrations
│   └── src/
│       ├── modules/         # auth, projects, logs, ingest, ai, queue, health
│       ├── middlewares/     # JWT auth, rate limiting, error handling
│       ├── config/          # env validation, Prisma, Redis, OpenAI
│       └── utils/
├── frontend/                # React + Vite dashboard
│   └── src/                 # pages, components, auth context, API client
├── docs/                    # setup, technical and troubleshooting guides
└── docker-compose.yml       # full stack: postgres, redis, backend, worker, frontend
```

---

## Documentation

| Guide | Contents |
|-------|----------|
| [docs/SETUP.md](docs/SETUP.md) | Full installation guide, environment variables, scripts, deployment |
| [docs/TECHNICAL.md](docs/TECHNICAL.md) | Architecture, data model, AI pipeline, caching, security, API reference, known limitations |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Fixes for common setup and runtime problems |

---

## License

MIT
