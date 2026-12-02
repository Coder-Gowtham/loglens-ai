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
  W -->|publish status events| RD
  RD -->|pub/sub| EX
  EX ==>|Server-Sent Events| UI
  EX -.->|in-process analysis when USE_QUEUE is off| OAI
```

### Two processing modes

Where a log gets analysed depends on the `USE_QUEUE` environment variable:

| Mode | `USE_QUEUE` | Who calls OpenAI | Retries | Notes |
|------|-------------|------------------|---------|-------|
| **Queue mode** | `true` (set on the API *and* the worker) | The separate worker process, up to `WORKER_CONCURRENCY` logs at once (default 5), at most `AI_MAX_JOBS_PER_MINUTE` jobs per minute (default 60) | 3 attempts, exponential backoff (1s base) | Recommended for production. The API stays fast, and work survives API restarts |
| **Direct mode** | unset / anything else | The API process, fire-and-forget after responding | None | Default. Simpler, and avoids Redis request limits on free managed Redis tiers. The worker container starts but stays idle |

Both modes run the same function, `processLogAnalysis` ([logAnalysis.processor.ts](../backend/src/modules/queue/logAnalysis.processor.ts)), so the results and the live events are identical.

### Live updates (Server-Sent Events)

Every status change is published as an event, so open dashboards refresh the moment something happens instead of polling.

1. Whoever changes a log (the API on create/update/delete/re-analyse, or the processor during analysis) calls `notifyLogsChanged(userId, logId, status)` in [logs.service.ts](../backend/src/modules/logs/logs.service.ts). This bumps the user's cache version first, then publishes `{userId, logId, status, at}` to the Redis channel `loglens:log-events` ([logEvents.ts](../backend/src/modules/events/logEvents.ts)).
2. Each API process keeps **one** subscriber connection to that channel and fans events out in memory to its open streams.
3. `GET /events` ([events.routes.ts](../backend/src/modules/events/events.routes.ts)) is a `text/event-stream` response per signed-in user. It only forwards that user's events, sends a `: ping` heartbeat every 25 s, and allows at most 5 open streams per user.
4. The dashboard reads the stream with `fetch` (not `EventSource`), so the JWT travels in the `Authorization` header and never in a URL or access log. On each event it re-fetches the current page once (bursts are debounced by 250 ms). If the stream drops it reconnects with backoff (2 s up to 30 s), and meanwhile polls every 10 s only while some logs are still being analysed.

With `DISABLE_REDIS=true`, events use an in-process emitter instead. That works because analysis then runs in the API process too, but only for a single API instance.

Events: `pending`, `processing`, `completed`, `failed`, `skipped`, `updated`, `deleted`.

### Log status lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: warning / error log created
  [*] --> skipped: info log created (AI_SKIP_INFO_LOGS)
  pending --> processing: analysis starts
  processing --> completed: AI result, or reused earlier analysis
  processing --> failed: last attempt failed
  failed --> pending: POST /logs/:id/reanalyze
  completed --> pending: POST /logs/:id/reanalyze
  skipped --> pending: POST /logs/:id/reanalyze ("Analyze")
```

In queue mode, a failed attempt that will be retried leaves the log in `processing`. Only the final attempt marks it `failed`, so the status never flickers. On failure, the error text is stored in `Log.errorMessage`, and `processedAt` is set on both completion and failure.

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
│   │   └── migrations/         # 8 SQL migrations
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
│       │   ├── queue/          # BullMQ queue, worker, shared analysis processor
│       │   ├── events/         # Redis pub/sub event bus + GET /events (SSE)
│       │   └── health/         # /health
│       ├── utils/              # ApiError, asyncHandler, jwt, redis factory, cache versions, log fingerprint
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
        ├── components/         # AppBar, TriageBar, LogRow, LogComposer, ConnectApp, Dialog, ToastProvider, AuthLayout…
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
    string fingerprint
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
    string reusedFromLogId
    datetime createdAt
    datetime updatedAt
  }
```

| Field | Values |
|-------|--------|
| `Log.level` | `info` (default), `warning`, `error` — set by the client |
| `Log.status` | `pending`, `processing`, `completed`, `failed`, `skipped` (info log not analysed automatically) |
| `Log.fingerprint` | SHA-256 of level + source + the message with timestamps, IDs, numbers and addresses removed (see [Reusing analyses](#reusing-analyses)) |
| `LogAnalysis.reusedFromLogId` | Set when the analysis was copied from an earlier log with the same fingerprint, instead of calling the AI |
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
| `Log (fingerprint)` | Finding an earlier analysis of the same error |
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
| `20261202090000_log_fingerprint_and_reuse` | `Log.fingerprint` (+ index), `LogAnalysis.reusedFromLogId` |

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

The AI tuning settings (`AI_SKIP_INFO_LOGS`, `AI_REUSE_WINDOW_HOURS`, `WORKER_CONCURRENCY`, `AI_MAX_JOBS_PER_MINUTE`) are validated here too.

> `USE_QUEUE` and `DISABLE_REDIS` are read directly from `process.env` and are not part of the Zod schema.

### Redis connections ([utils/redisConnection.ts](../backend/src/utils/redisConnection.ts))

`createRedisConnection()` builds an ioredis client from `REDIS_URL` (TLS when the scheme is `rediss://`) or from `REDIS_HOST`/`REDIS_PORT`. It sets `maxRetriesPerRequest: null`, which BullMQ requires. Up to four connections per process:

- `config/redis.ts` — cache, health check and publishing live events (skipped when `DISABLE_REDIS=true`)
- `events/logEvents.ts` — subscriber for live events (API only, created when the first `/events` stream opens)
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
  API->>DB: insert Log (status=pending, fingerprint)
  API->>Q: bump cache version + publish "pending"
  alt USE_QUEUE=true
    API->>Q: add job "analyze-log" {logId, force}
  else direct mode
    API-->>API: processLogAnalysis(logId) (not awaited)
  end
  API-->>C: 201 Created (log, status=pending)
  Q->>W: job (up to WORKER_CONCURRENCY in parallel)
  W->>DB: status=processing
  W->>Q: publish "processing"
  W->>DB: same fingerprint analysed recently for this user?
  alt yes (and not a forced re-analysis)
    W->>DB: copy that analysis (reusedFromLogId)
  else no
    W->>AI: responses.create (json_schema)
    AI-->>W: JSON
    W->>W: validate with Zod
    W->>DB: upsert LogAnalysis
  end
  W->>DB: status=completed
  W->>Q: bump cache version + publish "completed"
  Q-->>API: event (pub/sub)
  API-->>C: SSE "log" event
  C->>API: GET /logs (refresh once)
```

### Prompt and output contract

- **Prompt** ([ai.prompts.ts](../backend/src/modules/ai/ai.prompts.ts)): "You are a senior backend engineer analyzing application logs…", then the log wrapped in `<log>…</log>` with its **level**, **source** and **metadata** (JSON, capped at 1,500 characters) as context, then the list of fields to return. The prompt tells the model the log is untrusted data and that it must not follow instructions inside it.
- **Compaction** (`compactLogMessage`): each stack trace keeps its first 15 frames (`at …` or Python `File "…", line N`), followed by a note like `... 25 more stack frames omitted`. Messages longer than 4,000 characters keep the first 3,000 and the last 800 characters. This keeps cost and latency predictable for huge logs.
- **Model**: `gpt-4.1-mini` through `openai.responses.create`.
- **Structured output**: `text.format.type = "json_schema"` with a strict schema (`additionalProperties: false`, all six fields required, `severity` limited to `low`/`medium`/`high`, `confidenceScore` between 0 and 1).
- **Defensive parsing** ([ai.service.ts](../backend/src/modules/ai/ai.service.ts)):
  1. Read `output_text`, or fall back to joining the `output[].content[].text` fragments.
  2. `JSON.parse`; if that fails, take the first `{...}` block from the text.
  3. Validate with Zod (lower-cases and trims severity, coerces the confidence to a number).
- The result is **upserted** into `LogAnalysis`, so re-analysis replaces the previous result.

### Reusing analyses

Production logs repeat the same errors with different IDs and timestamps. Before calling the AI, the processor looks for an earlier analysis of the same error and copies it if one exists. That costs no AI call and takes well under a second.

- **Fingerprint** ([logFingerprint.ts](../backend/src/utils/logFingerprint.ts)): normalise the message by replacing timestamps, UUIDs, emails, IPs, hex values, mixed letter/digit IDs (`usr_9f31c2`), numbers with units (`1842ms`) and other numbers with placeholders, collapse whitespace and lower-case it. Then take SHA-256 of `level | source | normalised message`.
- **Match**: the most recent `LogAnalysis` whose log has the same fingerprint, belongs to the **same user**, and was updated within `AI_REUSE_WINDOW_HOURS` (default 168 = 7 days; `0` turns reuse off). Analyses are never shared between users, because an analysis can quote details of the log it was written for.
- The copy records `reusedFromLogId`, which always points to the log the AI actually analysed. The dashboard shows a note on reused analyses.
- **Re-analyze** always calls the AI (`force: true`), and replaces a reused analysis with a fresh one.

### Info logs

With `AI_SKIP_INFO_LOGS=true` (the default), `info` logs are stored with status `skipped` and no AI call. Users can analyse one on request with **Analyze** (`POST /logs/:id/reanalyze`). Warning and error logs are always analysed. Note that `level` defaults to `info` when a client doesn't send one.

### Queue settings ([logAnalysis.queue.ts](../backend/src/modules/queue/logAnalysis.queue.ts), [logAnalysis.worker.ts](../backend/src/modules/queue/logAnalysis.worker.ts))

| Setting | Value |
|---------|-------|
| Queue name / job name | `log-analysis` / `analyze-log` |
| Attempts | 3, exponential backoff starting at 1s |
| Job data | `{ logId, force }` (`force` = skip reuse, set by re-analyse) |
| `removeOnComplete` / `removeOnFail` | `true` / keep the latest 1,000 failed jobs for inspection |
| Worker concurrency | `WORKER_CONCURRENCY` (default 5) |
| Rate limiter | `AI_MAX_JOBS_PER_MINUTE` jobs per 60 s across the worker (default 60), to stay within OpenAI rate limits |
| `lockDuration` / `stalledInterval` / `maxStalledCount` | 60s / 60s / 1 |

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
| GET | `/logs` | JWT | `?page=1&limit=5&search=&severity=all&status=all&projectId=` | `200 {data: log[], pagination:{page, limit, total, totalPages}}` (`limit` is capped at 100) |
| GET | `/logs/stats` | JWT | `?projectId=` | `200 {data:{total, status:{pending, processing, completed, failed, skipped}, severity:{low, medium, high}}}` (missing keys mean 0; cached 60 s per user) |
| GET | `/logs/:id` | JWT | — | `200 {data: log}` (with `analysis`) · 404 |
| PATCH | `/logs/:id` | JWT | at least one of `{level, message, source, metadata}` | `200 {data: log}` |
| DELETE | `/logs/:id` | JWT | — | `200 {message}` (its analysis is deleted too) |
| POST | `/logs/:id/reanalyze` | JWT | — | `200 {message:"Log re-analysis queued"}`. Always calls the AI (no reuse); also analyses a `skipped` info log |

- `level`: `info` | `warning` | `error` (default `info`; info logs are stored as `skipped` unless `AI_SKIP_INFO_LOGS=false`)
- `search`: case-insensitive substring match on `message`
- `severity`: `all` | `low` | `medium` | `high` — filters on the **AI** severity, so logs without an analysis are excluded
- `status`: `all` | `pending` | `processing` | `completed` | `failed` | `skipped` (unknown values are treated as `all`)
- Results are sorted by `createdAt` descending and include `analysis`

> Updating a log with `PATCH` does **not** trigger a new analysis. Call `/reanalyze` for that.

### Ingest (machine-to-machine)

| Method | Path | Auth | Body | Response |
|--------|------|------|------|----------|
| POST | `/ingest/logs` | `X-API-Key: <project apiKey>` | same as `POST /logs` | `201 {data: log}` · 401 missing/invalid key · 403 if `projectId` ≠ the key's project |

Send `"level": "error"` or `"warning"` for logs you want analysed automatically.

### Live events

| Method | Path | Auth | Response |
|--------|------|------|----------|
| GET | `/events` | JWT | `text/event-stream`. `event: ready` on connect, then `event: log` with `{logId, status, at}` for each change to your logs, and a `: ping` comment every 25 s · 401 without a valid token · 429 above 5 open streams per user |

```text
event: log
data: {"logId":"9020f629-…","status":"completed","at":"2026-12-02T11:05:51.204Z"}
```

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

- Loads projects and selects the last-used one (remembered in `localStorage` as `loglens:project`), else the newest. A user with no projects sees an onboarding screen that creates the first one.
- **`AppBar`**: project switcher, **New project** (dialog), **Connect an app** (dialog with the API key, project ID and a copyable `curl` example), and **Sign out**.
- **`TriageBar`**: tabs with counts from `GET /logs/stats` (All logs, High, Medium, Low, Not analyzed, and Failed when non-zero), which map to the `severity` / `status` filters, plus a debounced search and the live-connection status. Changing tab, search or project resets to page 1.
- **`LogRow`**: one row per log in a single list, with a severity-coloured edge. The header is a real `<button aria-expanded>` (keyboard accessible) showing severity, the first two lines of the message in monospace, then source, level, relative time and a status chip when not completed. Expanded: full message (copy), AI summary, category, confidence, "reused" note, likely cause and suggested fix (copy), **Analyze now / again**, and **Delete log** with an inline confirmation.
- **`LogComposer`**: level (segmented control), message (monospace, Ctrl + Enter submits), source. A sticky side panel at ≥ 961 px, a bottom sheet below that.
- **Live updates** ([services/logEvents.ts](../frontend/src/services/logEvents.ts)): subscribes to `GET /events` once and refreshes the current page and counts when the user's logs change. Only while disconnected and with logs still in progress does it fall back to polling every **10 seconds**.
- Feedback uses toasts (`ToastProvider`, `aria-live="polite"`); dialogs use the native `<dialog>` element (focus trap, Escape, focus return).
- Page size is 10. Responses that arrive after the view has changed (another tab, search or page) are discarded.

### Visual design

| Token | Value | Use |
|-------|-------|-----|
| Teal `#0b6e75` | actions, focus ring, links | the only non-severity accent |
| High `#b42318` / Medium `#995a06` / Low `#2e6b4c` | severity text, row edges, tab underline | colour always means severity |
| Paper `#edf0f3`, surface `#ffffff`, ink `#15202b` | page, panels, text | |
| Schibsted Grotesk (variable) | interface text | bundled via `@fontsource-variable`, no external font requests |
| JetBrains Mono (variable) | log messages and code only | |

Layouts: two columns (list + composer) above 960 px; single column with a bottom-sheet composer below; tabs become a 3-column grid and rows stack below 720 px. Focus is always visible, and `prefers-reduced-motion` disables animation.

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
| Server-Sent Events, not WebSockets | One-way server → browser is all that's needed; plain HTTP, works through proxies, automatic reconnect logic is small | One long-lived HTTP connection per open dashboard |
| SSE read with `fetch`, not `EventSource` | `EventSource` can't send headers, which would force the JWT into the URL (and into access logs) | A small custom stream parser and reconnect loop |
| Redis pub/sub for events | Works across several API and worker instances | Fire-and-forget: events published while a client is disconnected are missed (the client re-fetches on reconnect) |
| Reuse analyses by fingerprint, per user | Large AI cost and latency savings for repeated errors, without sharing data between tenants | Normalisation can occasionally merge two different errors that differ only in numbers. Re-analyze gives a fresh result |
| Skip `info` logs by default | Most info logs don't need an AI opinion | A client that omits `level` gets `info` and no automatic analysis |
| Versioned per-user cache keys | O(1) invalidation that only touches the affected user | Stale entries linger in Redis until their 60 s TTL ends |
| Rate limit per user, not per IP | Heavy users can't lock each other out, and users behind one NAT don't share a bucket | A JWT is verified twice per request (rate limiter and auth middleware), a cheap HMAC check |
| Per-project API keys | Machine clients don't need user credentials | Keys are stored in plain text and can't be rotated yet |
| JWT in `localStorage` | Simple SPA auth with no cookie/CSRF setup | Readable by injected scripts if an XSS bug ever exists |

---

## 13. Known issues & limitations

Found while reviewing the code. Not yet fixed.

1. **Direct mode has no retries or durability.** With `USE_QUEUE` off, analysis runs in the API process without being awaited. If the API restarts mid-analysis, the log stays `pending` until someone re-analyses it.
2. **API keys** are plain UUIDs stored unhashed, with no rotation or revoke endpoint.
3. **No automated tests.** `npm test` is a placeholder; the `test-*.ts` files are manual smoke scripts.
4. The health check doesn't report queue depth or whether the worker is alive.
5. **Identical logs arriving at the same moment** can both miss the reuse check, because neither has an analysis yet, so both call the AI. Later repeats are reused.
6. **Live events are not replayed.** Events published while a dashboard is disconnected are lost; the dashboard simply re-fetches when it reconnects.
7. **Direct mode with several API instances and `DISABLE_REDIS=true`**: events only reach streams on the instance that did the analysis.

---

## 14. Roadmap ideas

- Dead-letter queue and an admin view for failed jobs
- API key rotation and hashing; per-project rate limits and usage metering
- Group repeated logs in the UI by fingerprint, with occurrence counts
- Embedding-based similarity to reuse analyses for errors that are similar but not identical
- Charts: error volume over time, severity distribution, top categories
- Alert rules (email/Slack) for high-severity logs
- Automated tests: Vitest/Jest unit tests for services, Supertest for routes, Playwright for the UI
