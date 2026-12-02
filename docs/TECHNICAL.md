# LogLens AI — Technical Documentation

## Contents

1. [System overview](#1-system-overview)
2. [Architecture](#2-architecture)
3. [Repository layout](#3-repository-layout)
4. [Data model](#4-data-model)
5. [Backend internals](#5-backend-internals)
6. [AI analysis pipeline](#6-ai-analysis-pipeline)
7. [Caching](#7-caching)
8. [API reference](#8-api-reference)
9. [Frontend](#9-frontend)
10. [Security](#10-security)
11. [Containers & deployment](#11-containers--deployment)
12. [Design decisions & trade-offs](#12-design-decisions--trade-offs)
13. [Known issues & limitations](#13-known-issues--limitations)
14. [Roadmap ideas](#14-roadmap-ideas)

---

## 1. System overview

LogLens AI receives application logs, stores them in PostgreSQL, and asks OpenAI (`gpt-4.1-mini`) to analyse each one. The model returns a **structured** result: severity, category, summary, possible cause, suggested fix and confidence score. Users log in to a React dashboard to browse, search, filter and re-analyse their logs.

Logs reach the system in two ways:

- **Dashboard** — a logged-in user submits a log (JWT auth).
- **Ingest API** — an external application posts to `/ingest/logs` with a per-project API key.

| Layer | Technology |
|-------|-----------|
| HTTP API | Express 5, TypeScript (ESM), Zod validation |
| Persistence | PostgreSQL 16 through Prisma 7 (`@prisma/adapter-pg` driver adapter) |
| Cache / queue broker | Redis 7 through ioredis |
| Background jobs | BullMQ (`log-analysis` queue) |
| AI | OpenAI Responses API with JSON-schema structured output |
| Auth | bcrypt password hashes, JWT bearer tokens |
| Frontend | React 19, Vite 8, React Router 7 |
| Packaging | Docker, Docker Compose, Nginx |

---

## 2. Architecture

```mermaid
flowchart LR
  subgraph clients [Clients]
    UI[React dashboard]
    APP[External app<br/>X-API-Key]
  end

  subgraph api [API process]
    EX[Express API]
  end

  subgraph async [Worker process]
    W[BullMQ worker]
  end

  PG[(PostgreSQL)]
  RD[(Redis<br/>cache + queue)]
  OAI[OpenAI API]

  UI -->|JWT| EX
  APP -->|API key| EX
  EX --> PG
  EX -->|cache| RD
  EX -->|enqueue when USE_QUEUE=true| RD
  RD --> W
  W --> OAI
  W --> PG
  EX -.->|in-process analysis when USE_QUEUE is off| OAI
```

### Two processing modes

Where a log gets analysed depends on the `USE_QUEUE` environment variable:

| Mode | `USE_QUEUE` | Who calls OpenAI | Retries | Notes |
|------|-------------|------------------|---------|-------|
| **Queue mode** | `true` (set on the API *and* the worker) | The separate worker process | 3 attempts, exponential backoff (1s base) | Recommended for production. The API stays fast, and work survives API restarts |
| **Direct mode** | unset / anything else | The API process, fire-and-forget after responding | None | Default. Simpler, and avoids Redis request limits on free managed Redis tiers. The worker container starts but stays idle |

Both modes run the same function, `processLogAnalysisById` ([logAnalysis.worker.ts](../backend/src/modules/queue/logAnalysis.worker.ts)), so the results are identical.

### Log status lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: log created / re-analysis requested
  pending --> processing: analysis starts
  processing --> completed: AI result saved
  processing --> failed: OpenAI or validation error
  failed --> pending: POST /logs/:id/reanalyze
  completed --> pending: POST /logs/:id/reanalyze
```

On failure, the error text is stored in `Log.errorMessage`, and `processedAt` is set on both completion and failure.

---

## 3. Repository layout

```text
loglens-ai/
├── docker-compose.yml          # postgres, redis, backend, worker, frontend
├── docs/                       # this documentation
├── backend/
│   ├── Dockerfile.api          # API image (migrate + start)
│   ├── Dockerfile.worker       # worker image (migrate + worker)
│   ├── Dockerfile              # copy of Dockerfile.api (kept for hosts that look for a plain Dockerfile)
│   ├── prisma.config.ts        # Prisma 7 config (schema path, DATABASE_URL)
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── migrations/         # 7 SQL migrations
│   └── src/
│       ├── server.ts           # API entry point
│       ├── worker.ts           # alternative worker entry point
│       ├── app.ts              # Express app: middleware + routes
│       ├── config/             # env (Zod), db (Prisma), redis, openai
│       ├── middlewares/        # auth (JWT), error handler, rate limits
│       ├── modules/
│       │   ├── auth/           # register, login, me
│       │   ├── projects/       # project CRUD + API keys
│       │   ├── logs/           # log CRUD, search, cache, analysis trigger
│       │   ├── ingest/         # API-key log ingestion
│       │   ├── ai/             # prompt, OpenAI call, response validation
│       │   ├── queue/          # BullMQ queue + worker
│       │   └── health/         # /health
│       ├── utils/              # ApiError, asyncHandler, jwt, redis factory, cache clear
│       └── test-*.ts           # manual smoke-test scripts
└── frontend/
    ├── Dockerfile              # multi-stage: Vite build → Nginx
    ├── nginx.conf              # SPA fallback to index.html
    └── src/
        ├── main.tsx / App.tsx  # router + auth provider
        ├── services/api.ts     # fetch wrapper (token, errors, 401 handling)
        ├── api/                # typed endpoint helpers (logs, projects)
        ├── context/AuthContext.tsx
        ├── pages/              # Login, Register, Dashboard
        ├── components/         # LogCard, LogCreateForm, LogFilters, StatusBadge, ProtectedRoute
        └── hooks/useDebounce.ts
```

Each backend module follows the same pattern: **routes → controller (Zod validation, HTTP) → service (business logic, Prisma)**.

---

## 4. Data model

Defined in [backend/prisma/schema.prisma](../backend/prisma/schema.prisma). All IDs are UUIDs.

```mermaid
erDiagram
  User ||--o{ Project : owns
  Project ||--o{ Log : contains
  Log ||--o| LogAnalysis : "analysed as"

  User {
    uuid id PK
    string name
    string email UK
    string passwordHash
    datetime createdAt
    datetime updatedAt
  }
  Project {
    uuid id PK
    string name
    string apiKey UK
    uuid userId FK
    datetime createdAt
    datetime updatedAt
  }
  Log {
    uuid id PK
    uuid projectId FK
    string level
    string message
    string source
    json metadata
    string status
    string errorMessage
    datetime processedAt
    datetime createdAt
    datetime updatedAt
  }
  LogAnalysis {
    uuid id PK
    uuid logId FK,UK
    string severity
    string category
    string summary
    string possibleCause
    string suggestedFix
    float confidenceScore
    datetime createdAt
    datetime updatedAt
  }
```

| Field | Values |
|-------|--------|
| `Log.level` | `info` (default), `warning`, `error` — set by the client |
| `Log.status` | `pending`, `processing`, `completed`, `failed` |
| `LogAnalysis.severity` | `low`, `medium`, `high` — set by the AI |
| `LogAnalysis.confidenceScore` | 0–1 |
| `Project.apiKey` | random UUID generated when the project is created |

**Multi-tenancy:** a log belongs to a project, and a project belongs to a user. Every JWT-authenticated log query filters on `project.userId = <current user>` (`userLogsWhere` in [logs.service.ts](../backend/src/modules/logs/logs.service.ts)), so users can never see each other's logs.

### Indexes

| Index | Speeds up |
|-------|-----------|
| `Log (projectId, createdAt DESC)` | The dashboard list: one project's logs, newest first |
| `Log USING GIN (message gin_trgm_ops)` | Case-insensitive `search` (`ILIKE '%text%'`), via the `pg_trgm` extension |
| `LogAnalysis (severity)` | The severity filter (exact match on the lower-case value) |
| `Project (userId, createdAt)` | Listing a user's projects |
| unique `User.email`, `Project.apiKey`, `LogAnalysis.logId` | Login, API-key lookup, joining a log to its analysis |

**Foreign keys:** `Project → User` and `Log → Project` use `ON DELETE RESTRICT`. `LogAnalysis → Log` uses `ON DELETE CASCADE`, so deleting a log also deletes its analysis.

### Migration history

| Migration | Change |
|-----------|--------|
| `20260429085206_init` | User, Project, Log tables |
| `20260429114607_add_user_password` | `User.passwordHash` |
| `20260508125700_add_log_status` | `Log.status` |
| `20260512091459_add_log_processing_status_fields` | `errorMessage`, `processedAt`, `updatedAt` |
| `20260512195134_add_log_analysis_table` | `LogAnalysis` table |
| `20261125150000_cascade_delete_log_analysis` | `LogAnalysis.logId` foreign key now `ON DELETE CASCADE` |
| `20261125160000_add_query_indexes` | `pg_trgm` extension and the query indexes listed above |

---

## 5. Backend internals

### Request pipeline ([app.ts](../backend/src/app.ts))

1. `trust proxy = 1`, so rate limiting sees the real client IP behind a load balancer
2. `helmet()` — security headers
3. `cors()` — origins from `CORS_ORIGINS`. Allowed headers: `Content-Type`, `Authorization`, `X-API-Key`
4. `express.json({ limit: "1mb" })`
5. `morgan("dev")` — request logging
6. `globalRateLimit` — per 15 minutes: **1000 requests per signed-in user** (keyed by the user ID from a valid JWT) or **100 per IP** for anonymous requests. A token with an invalid signature counts as anonymous
7. Routers: `/health`, `/auth`, `/logs`, `/projects`, `/ingest`
8. 404 handler → `{ "message": "Route not found" }`
9. `errorMiddleware` — `ApiError` becomes its status code and message; anything else becomes `500 Internal Server Error`

Async controllers are wrapped in `asyncHandler`, so rejected promises reach the error middleware.

### Configuration ([config/env.ts](../backend/src/config/env.ts))

Environment variables are parsed with Zod when the process starts. If `DATABASE_URL`, `JWT_SECRET` or `OPENAI_API_KEY` is missing, the process prints the errors and exits. See [SETUP.md](SETUP.md#3-environment-variables) for the full list.

> `USE_QUEUE` and `DISABLE_REDIS` are read directly from `process.env` and are not part of the Zod schema.

### Redis connections ([utils/redisConnection.ts](../backend/src/utils/redisConnection.ts))

`createRedisConnection()` builds an ioredis client from `REDIS_URL` (TLS when the scheme is `rediss://`) or from `REDIS_HOST`/`REDIS_PORT`. It sets `maxRetriesPerRequest: null`, which BullMQ requires. Three connections can exist:

- `config/redis.ts` — cache and health check (skipped when `DISABLE_REDIS=true`)
- `queue/logAnalysis.queue.ts` — queue producer (loaded lazily, only in queue mode)
- `queue/logAnalysis.worker.ts` — worker consumer (only when `USE_QUEUE=true`)

### Error response format

```json
{ "message": "Validation failed", "errors": [{ "field": "email", "message": "Invalid email address" }] }
```

Validation errors return 400 with an `errors` array. Other errors return `{ "message": "..." }` with the right status code.

---

## 6. AI analysis pipeline

Code: [modules/ai](../backend/src/modules/ai) and [modules/queue](../backend/src/modules/queue).

```mermaid
sequenceDiagram
  participant C as Client
  participant API as Express API
  participant DB as PostgreSQL
  participant Q as Redis / BullMQ
  participant W as Worker
  participant AI as OpenAI

  C->>API: POST /logs (or /ingest/logs)
  API->>DB: insert Log (status=pending)
  alt USE_QUEUE=true
    API->>Q: add job "analyze-log" {logId}
  else direct mode
    API-->>API: processLogAnalysisById(logId) (not awaited)
  end
  API->>Q: bump the user's cache version
  API-->>C: 201 Created (log, status=pending)
  Q->>W: job
  W->>DB: status=processing
  W->>AI: responses.create (json_schema)
  AI-->>W: JSON
  W->>W: validate with Zod
  W->>DB: upsert LogAnalysis, status=completed
  W->>Q: bump the owner's cache version
  loop every 3s while pending/processing
    C->>API: GET /logs
  end
```

### Prompt and output contract

- **Prompt** ([ai.prompts.ts](../backend/src/modules/ai/ai.prompts.ts)): "You are a senior backend engineer analyzing application logs…", followed by the log message and the list of fields to return.
- **Model**: `gpt-4.1-mini` through `openai.responses.create`.
- **Structured output**: `text.format.type = "json_schema"` with a strict schema (`additionalProperties: false`, all six fields required, `severity` limited to `low`/`medium`/`high`, `confidenceScore` between 0 and 1).
- **Defensive parsing** ([ai.service.ts](../backend/src/modules/ai/ai.service.ts)):
  1. Read `output_text`, or fall back to joining the `output[].content[].text` fragments.
  2. `JSON.parse`; if that fails, take the first `{...}` block from the text.
  3. Validate with Zod (lower-cases and trims severity, coerces the confidence to a number).
- The result is **upserted** into `LogAnalysis`, so re-analysis replaces the previous result.

Only `log.message` is sent to OpenAI. `source` and `metadata` are not included in the prompt.

### Queue settings ([logAnalysis.queue.ts](../backend/src/modules/queue/logAnalysis.queue.ts), [logAnalysis.worker.ts](../backend/src/modules/queue/logAnalysis.worker.ts))

| Setting | Value |
|---------|-------|
| Queue name / job name | `log-analysis` / `analyze-log` |
| Attempts | 3, exponential backoff starting at 1s |
| `removeOnComplete` / `removeOnFail` | `true` / `false` (failed jobs are kept for inspection) |
| Worker concurrency | 1 |
| `lockDuration` / `stalledInterval` / `maxStalledCount` | 30s / 60s / 1 |

If the worker sees Upstash's "max requests limit exceeded" error, it logs a hint to set `USE_QUEUE=false`.

---

## 7. Caching

`GET /logs` responses are cached in Redis for **60 seconds**.

- **Key**: `logs:user:<userId>:v<version>:page:<n>:limit:<n>:search:<text>:severity:<s>:project:<projectId|all>`. The user ID in the key keeps one tenant from receiving another's cached data.
- **Invalidation** ([clearLogsCache.ts](../backend/src/utils/clearLogsCache.ts)): each user has a version counter, `logs:ver:<userId>`. When that user's logs change (create, update, delete, re-analyse, or an analysis completing or failing), the counter is incremented with a single `INCR`. New reads use the new version, so the old entries are never read again and expire within 60 seconds. Other users' caches are untouched, and Redis never scans its keys.
- **Failure tolerance**: Redis read/write errors are logged and the request falls back to PostgreSQL. With `DISABLE_REDIS=true`, caching is skipped entirely.

---

## 8. API reference

Base URL: `http://localhost:5000`. All bodies are JSON. **JWT** means the header `Authorization: Bearer <token>` is required.

### Health

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/health` | — | `200 {status:"ok", checks:{api,database,redis}}` or `503 {status:"degraded", ...}` |

### Auth — rate limited to 5 requests/min per IP on register and login

| Method | Path | Auth | Body | Response |
|--------|------|------|------|----------|
| POST | `/auth/register` | — | `{name (≥2), email, password (≥8)}` | `201 {data:{user, token}}` · 400 if the user exists |
| POST | `/auth/login` | — | `{email, password}` | `200 {data:{user, token}}` · 401 for invalid credentials |
| GET | `/auth/me` | JWT | — | `200 {data:{id, name, email, createdAt}}` |

Emails are trimmed and lower-cased. Passwords are hashed with bcrypt (cost 12).

### Projects

| Method | Path | Auth | Body | Response |
|--------|------|------|------|----------|
| POST | `/projects` | JWT | `{name (1–100)}` | `201 {data: project}` (includes `apiKey`) |
| GET | `/projects` | JWT | — | `200 {data: project[]}`, newest first |
| GET | `/projects/:id` | JWT | — | `200 {data: project}` · 404 |

### Logs

| Method | Path | Auth | Body / query | Response |
|--------|------|------|--------------|----------|
| POST | `/logs` | JWT | `{projectId, message, level?, source?, metadata?}` | `201 {data: log}` · 404 if the project isn't yours |
| GET | `/logs` | JWT | `?page=1&limit=5&search=&severity=all&projectId=` | `200 {data: log[], pagination:{page, limit, total, totalPages}}` |
| GET | `/logs/:id` | JWT | — | `200 {data: log}` (with `analysis`) · 404 |
| PATCH | `/logs/:id` | JWT | at least one of `{level, message, source, metadata}` | `200 {data: log}` |
| DELETE | `/logs/:id` | JWT | — | `200 {message}` (its analysis is deleted too) |
| POST | `/logs/:id/reanalyze` | JWT | — | `200 {message:"Log re-analysis queued"}` |

- `level`: `info` | `warning` | `error`
- `search`: case-insensitive substring match on `message`
- `severity`: `all` | `low` | `medium` | `high` — filters on the **AI** severity, so logs without an analysis are excluded
- Results are sorted by `createdAt` descending and include `analysis`

> Updating a log with `PATCH` does **not** trigger a new analysis. Call `/reanalyze` for that.

### Ingest (machine-to-machine)

| Method | Path | Auth | Body | Response |
|--------|------|------|------|----------|
| POST | `/ingest/logs` | `X-API-Key: <project apiKey>` | same as `POST /logs` | `201 {data: log}` · 401 missing/invalid key · 403 if `projectId` ≠ the key's project |

---

## 9. Frontend

### Routing ([App.tsx](../frontend/src/App.tsx))

| Path | Page | Access |
|------|------|--------|
| `/` | redirects to `/dashboard` or `/login` | — |
| `/login`, `/register` | Login / Register | public |
| `/dashboard` | Dashboard | `ProtectedRoute` (needs a token) |
| `*` | redirects to `/` | — |

### Auth flow ([AuthContext.tsx](../frontend/src/context/AuthContext.tsx))

- The token is stored in `localStorage` under `token`.
- On load, a stored token is checked with `GET /auth/me`. A 401 logs the user out.
- `services/api.ts` adds the bearer token to every request. On any 401, it removes the token and dispatches a global `unauthorized` event, which `AuthContext` handles by logging out.

### Dashboard behaviour ([Dashboard.tsx](../frontend/src/pages/Dashboard.tsx))

- Loads projects, selects the first one, then loads its logs (page size 5).
- The search box is debounced (`useDebounce`). Changing search, severity or project resets to page 1.
- **Polling**: while any visible log is `pending` or `processing`, it refreshes every **3 seconds**. After **Re-analyze**, it polls until that log is `completed`/`failed` or 20 attempts have passed.
- `LogCreateForm` creates projects (a pop-up from the project dropdown) and submits logs.
- `LogCard` shows the status badge, AI severity (or the level if there's no analysis yet), and the analysis details.

The API base URL comes from `VITE_API_URL` at **build time** (default `http://localhost:5000`).

---

## 10. Security

| Control | Implementation |
|---------|----------------|
| Password storage | bcrypt, cost 12; the hash is never returned |
| Authentication | JWT (HS256) signed with `JWT_SECRET`, lifetime `JWT_EXPIRES_IN` |
| Authorization | Every log/project query is scoped to the authenticated user; ingest is scoped to the API key's project |
| Input validation | Zod on all bodies and on `:id` params (UUID) |
| Rate limiting | 1000 req / 15 min per signed-in user, 100 req / 15 min per IP when anonymous; login/register 5 req / min per IP |
| HTTP hardening | Helmet headers, CORS allow-list, 1 MB JSON body limit |
| Error leakage | Unexpected errors return a generic 500 message |
| Secrets | Real `.env` files are git-ignored; only placeholder `.env.example` files are committed |

---

## 11. Containers & deployment

### docker-compose.yml

| Service | Image / build | Host port | Depends on | Notes |
|---------|---------------|-----------|------------|-------|
| `postgres` | `postgres:16` | **5433** → 5432 | — | Volume `postgres_data`, health check `pg_isready` |
| `redis` | `redis:7` | **6380** → 6379 | — | Health check `redis-cli ping` |
| `backend` | `backend/Dockerfile.api` | 5000, 5555 | postgres, redis (healthy) | `env_file: backend/.env` + overrides for `DATABASE_URL`, `REDIS_*`, `PORT`, `NODE_ENV=production` |
| `worker` | `backend/Dockerfile.worker` | — | postgres, redis, backend | Runs `npm run worker:prod` |
| `frontend` | `frontend/Dockerfile` | 8080 → 80 | backend | Build arg `VITE_API_URL=http://localhost:5000` |

Inside the Compose network, services reach each other by name (`postgres:5432`, `redis:6379`). The host ports only matter for tools running on your machine.

`DATABASE_URL` uses the Compose expression `${DATABASE_URL:-postgresql://postgres:password@postgres:5432/loglens}`. A `DATABASE_URL` set in your shell or in a root `.env` file overrides it; otherwise the built-in Postgres is used.

### Images

- **API / worker**: multi-stage build. The build stage runs `npm ci` and `tsc`. The runtime stage (`node:22-alpine`, `NODE_ENV=production`) installs only production dependencies (`npm ci --omit=dev`, which also runs `prisma generate`) and copies the compiled `dist/`. That's about 774 MB, down from 1.08 GB. Most of what remains is the Prisma CLI, which has to stay because both containers run `prisma migrate deploy` on start (safe to run concurrently thanks to Prisma's advisory lock).
- **Frontend**: multi-stage build — `node:22-alpine` builds the app, then `nginx:alpine` serves `dist/` with an SPA fallback.

---

## 12. Design decisions & trade-offs

| Decision | Why | Trade-off |
|----------|-----|-----------|
| Queue + separate worker | OpenAI calls are slow and rate-limited. A queue keeps the API responsive, adds retries, and lets the worker scale on its own | More moving parts. Hence the `USE_QUEUE` switch and direct mode |
| Structured JSON output + Zod | Predictable parsing, so bad AI output fails loudly instead of corrupting data | Each schema change has to be made in two places |
| Upsert of `LogAnalysis` | Re-analysis is idempotent | History of earlier analyses is lost |
| Polling instead of WebSockets | Simple, and works through any proxy | Extra requests while logs are pending |
| Versioned per-user cache keys | O(1) invalidation that only touches the affected user | Stale entries linger in Redis until their 60 s TTL ends |
| Rate limit per user, not per IP | Polling can't lock a user out, and users behind one NAT don't share a bucket | A JWT is verified twice per request (rate limiter and auth middleware), a cheap HMAC check |
| Per-project API keys | Machine clients don't need user credentials | Keys are stored in plain text and can't be rotated yet |
| JWT in `localStorage` | Simple SPA auth with no cookie/CSRF setup | Readable by injected scripts if an XSS bug ever exists |

---

## 13. Known issues & limitations

Found while reviewing the code. Not yet fixed.

1. **Direct mode has no retries or durability.** With `USE_QUEUE` off, analysis runs in the API process without being awaited. If the API restarts mid-analysis, the log stays `pending` until someone re-analyses it.
2. **Status flickers during queue retries.** On each failed attempt, the log is marked `failed`, then `processing` again on the retry.
3. **API keys** are plain UUIDs stored unhashed, with no rotation or revoke endpoint.
4. **No automated tests.** `npm test` is a placeholder; the `test-*.ts` files are manual smoke scripts.
5. The health check doesn't report queue depth or whether the worker is alive.

---

## 14. Roadmap ideas

- Server-Sent Events or WebSockets instead of polling
- Dead-letter queue and an admin view for failed jobs
- API key rotation and hashing; per-project rate limits and usage metering
- Include `source` and `metadata` in the AI prompt for richer context
- Group similar logs (embeddings or fingerprints) to avoid analysing duplicates
- Charts: error volume over time, severity distribution, top categories
- Alert rules (email/Slack) for high-severity logs
- Automated tests: Vitest/Jest unit tests for services, Supertest for routes, Playwright for the UI
