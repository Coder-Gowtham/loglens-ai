# Setup & Running LogLens AI

There are two ways to run the project:

- **[Option A — Docker (full stack)](#option-a--docker-full-stack)**: one command, closest to production. Best for trying the app.
- **[Option B — Local development](#option-b--local-development)**: Postgres and Redis in Docker, the API/worker/frontend run directly on your machine with hot reload. Best for writing code.

---

## 1. Prerequisites

| Tool | Version | Needed for |
|------|---------|------------|
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) | recent (Compose v2+) | Both options |
| [Node.js](https://nodejs.org/) | 22.x (matches the Docker images) | Option B |
| npm | comes with Node | Option B |
| OpenAI API key | — | AI analysis (both options) |

On Windows, Docker Desktop uses the WSL 2 backend. **Docker Desktop must be running** before any `docker` command works (see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#docker-cannot-connect-to-the-docker-api)).

> Keep the project **outside OneDrive-synced folders**. Files that OneDrive manages can't be read by Docker builds (see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#build-fails-with-invalid-file-request-dockerfile)).

---

## 2. Ports used

| Service | Port on your machine | Port inside Docker network |
|---------|----------------------|----------------------------|
| Frontend (Docker / Nginx) | 8080 | 80 |
| Frontend (Vite dev server) | 5173 | — |
| Backend API | 5000 | 5000 |
| Prisma Studio (optional) | 5555 | 5555 |
| PostgreSQL | **5433** | 5432 |
| Redis | **6380** | 6379 |

PostgreSQL and Redis are published on host ports **5433** and **6380** instead of the defaults (5432 and 6379). That way they don't clash with a PostgreSQL installed directly on Windows or with other projects' containers. Containers still talk to each other on `postgres:5432` and `redis:6379`.

---

## 3. Environment variables

Start from the example files, which contain placeholders only:

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env
```

The real `.env` files are ignored by git, so never commit secrets to the example files.

### `backend/.env`

Used by the API and worker in both options. In Docker, `docker-compose.yml` loads this file and then **overrides** `DATABASE_URL`, `REDIS_HOST`, `REDIS_PORT`, `PORT` and `NODE_ENV` with container-appropriate values.

```dotenv
PORT=5000
NODE_ENV=development

# Local dev: Postgres from docker compose, published on host port 5433
DATABASE_URL=postgresql://postgres:password@localhost:5433/loglens

JWT_SECRET=replace_with_a_long_random_string
JWT_EXPIRES_IN=7d

OPENAI_API_KEY=sk-...

CORS_ORIGINS=http://localhost:8080,http://127.0.0.1:8080,http://localhost:5173,http://127.0.0.1:5173

# Local dev: Redis from docker compose is published on host port 6380
REDIS_HOST=127.0.0.1
REDIS_PORT=6380

# Optional
# USE_QUEUE=true      # analyse logs through BullMQ + the worker (see below)
# DISABLE_REDIS=true  # turn off the Redis cache / health check entirely

# AI analysis tuning (defaults shown)
# AI_SKIP_INFO_LOGS=true        # info logs are stored as "skipped" and analysed only on request
# AI_REUSE_WINDOW_HOURS=168     # reuse an earlier analysis of the same error for 7 days (0 = never)
# WORKER_CONCURRENCY=5          # logs analysed in parallel by the worker
# AI_MAX_JOBS_PER_MINUTE=60     # worker-wide cap on AI jobs, to respect OpenAI rate limits
# REDIS_URL=rediss://default:password@host:6379   # managed Redis (takes priority over HOST/PORT)
```

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `DATABASE_URL` | ✅ | — | PostgreSQL connection string |
| `JWT_SECRET` | ✅ | — | Secret used to sign login tokens |
| `OPENAI_API_KEY` | ✅ | — | Used by the AI analysis (`gpt-4.1-mini`) |
| `PORT` | | `5000` | API port |
| `NODE_ENV` | | `development` | `development` / `production` / `test` |
| `JWT_EXPIRES_IN` | | `7d` | Token lifetime |
| `CORS_ORIGINS` | | localhost 8080/5173 + Railway URL | Comma-separated list of allowed browser origins |
| `REDIS_URL` | | — | Full Redis URL; `rediss://` enables TLS. Overrides host/port |
| `REDIS_HOST` | | `127.0.0.1` | Redis host |
| `REDIS_PORT` | | `6379` | Redis port (**set to 6380** for local dev) |
| `USE_QUEUE` | | unset (off) | `true` = enqueue analysis in BullMQ and process it in the worker. Otherwise the API analyses logs itself, in-process |
| `DISABLE_REDIS` | | unset | `true` = no Redis cache connection; live events stay in-process (the BullMQ queue still needs Redis if `USE_QUEUE=true`) |
| `AI_SKIP_INFO_LOGS` | | `true` | `info` logs are saved as `skipped` and only analyzed when someone clicks **Analyze now**. `false` = analyse every log |
| `AI_REUSE_WINDOW_HOURS` | | `168` | Reuse an earlier analysis of the same error (same user, same fingerprint) if it's newer than this. `0` = always call the AI |
| `WORKER_CONCURRENCY` | | `5` | How many logs the worker analyses in parallel (1–50) |
| `AI_MAX_JOBS_PER_MINUTE` | | `60` | Upper limit on AI jobs per minute across the worker. Lower it if OpenAI returns 429 rate-limit errors |

The API validates these at startup ([backend/src/config/env.ts](../backend/src/config/env.ts)) and exits with a list of problems if a required one is missing.

### `frontend/.env` (Option B only)

```dotenv
VITE_API_URL=http://localhost:5000
```

In Docker, this value is baked in at build time through the `VITE_API_URL` build argument in `docker-compose.yml`.

---

## Option A — Docker (full stack)

1. Start **Docker Desktop** and wait until it shows "Engine running". Check with:
   ```powershell
   docker info
   ```
2. Create `backend/.env` (see [above](#backendenv)). At minimum, set `JWT_SECRET` and `OPENAI_API_KEY`.
3. From the repository root, build and start everything:
   ```powershell
   docker compose up --build
   ```
   Add `-d` to run in the background.

What happens:

- `postgres` and `redis` start and wait until their health checks pass.
- `backend` runs `prisma migrate deploy` (creates or updates the tables), then starts the API on port 5000.
- `worker` runs migrations too, then starts the BullMQ worker (idle unless `USE_QUEUE=true`).
- `frontend` serves the built React app through Nginx on port 8080.

4. Verify:
   ```powershell
   curl http://localhost:5000/health
   ```
   Expected: `{"status":"ok", ... "checks":{"api":"ok","database":"ok","redis":"ok"}}`
5. Open **http://localhost:8080**.

### Everyday Docker commands

| Task | Command |
|------|---------|
| Start (background) | `docker compose up -d` |
| Rebuild after code changes | `docker compose up -d --build` |
| Container status | `docker compose ps` |
| Follow logs | `docker compose logs -f backend worker` |
| Stop (keep data) | `docker compose down` |
| Stop and **wipe the database** | `docker compose down -v` |
| Prisma Studio (DB browser) | `docker exec -it loglens-backend npx prisma studio --port 5555 --browser none`, then open http://localhost:5555 |

---

## Option B — Local development

1. Start only the databases in Docker:
   ```powershell
   docker compose up -d postgres redis
   ```
2. Create `backend/.env` and `frontend/.env` (see [above](#3-environment-variables)). Make sure `DATABASE_URL` points at `localhost:5433` and `REDIS_PORT=6380`.
3. Install backend dependencies and apply the database migrations. `npm install` also runs `prisma generate` automatically.
   ```powershell
   cd backend; npm install; npx prisma migrate deploy
   ```
4. **Terminal 1 — API** (hot reload with `tsx watch`):
   ```powershell
   cd backend; npm run dev
   ```
5. **Terminal 2 — worker** (only needed if `USE_QUEUE=true`):
   ```powershell
   cd backend; npm run worker
   ```
6. **Terminal 3 — frontend**:
   ```powershell
   cd frontend; npm install; npm run dev
   ```
7. Open **http://localhost:5173**.

### npm scripts

| Location | Command | Purpose |
|----------|---------|---------|
| backend | `npm run dev` | API with hot reload (`tsx watch src/server.ts`) |
| backend | `npm run worker` | BullMQ worker (development) |
| backend | `npm run build` | Compile TypeScript to `dist/` |
| backend | `npm start` | Run migrations, then the compiled API |
| backend | `npm run worker:prod` | Run migrations, then the compiled worker |
| frontend | `npm run dev` | Vite dev server |
| frontend | `npm run build` | Type-check and build for production |
| frontend | `npm run lint` | ESLint |
| frontend | `npm run preview` | Serve the production build locally |

### Database tasks

| Task | Command (in `backend/`) |
|------|-------------------------|
| Apply existing migrations | `npx prisma migrate deploy` |
| Create a migration after editing `schema.prisma` | `npx prisma migrate dev --name <change_name>` |
| Regenerate the Prisma client | `npx prisma generate` |
| Browse data | `npx prisma studio` |

### Manual test scripts

`backend/src/` contains standalone scripts for checking each dependency on its own. Run them with `npx tsx`:

| Script | Checks |
|--------|--------|
| `src/test-db.ts` | Database connection (creates a test user) |
| `src/test-redis.ts` | Redis connection |
| `src/test-openai.ts` | OpenAI API key and model access |
| `src/test-ai-analysis.ts` | The full structured log analysis |
| `src/test-queue.ts` | Enqueuing a BullMQ job |
| `src/seed-project.ts` | Creates a test user and project |

Example: `npx tsx src/test-openai.ts`

---

## 4. Using the app

1. **Register** at `/register` (name, email, password of 8+ characters). You're logged in straight away.
2. You're asked to **create your first project**. Name it after the service whose logs you'll add. Later, switch projects or add more from the top bar.
3. In **Add a log** (a side panel on desktop, the **Add a log** button on mobile), pick a **Level**, paste a log or stack trace into **Message** and click **Add log** (or press Ctrl + Enter). Error and warning logs are analyzed automatically. Info logs are saved as **Not analyzed** to save AI cost; open one and click **Analyze now** if you need it.
4. The log appears at the top of the list and its analysis arrives live, with no page refresh. **Live** next to the search box shows the connection is up, and how many logs are being analyzed.
5. Click a row (or focus it and press Enter) to see the full message, the AI summary, category and confidence, the likely cause and the suggested fix (with **Copy**). If the same error was analyzed before, the earlier analysis is reused instantly (the row says so). **Analyze again** gets a fresh AI result; **Delete log** removes it after you confirm.
6. Use the severity tabs (**All logs**, **High**, **Medium**, **Low**, **Not analyzed**, and **Failed** when there are any) and search to triage. Pages hold 10 logs.

### Sending logs from another application

Every project has an API key (`apiKey`, returned by `GET /projects`). Machines can send logs without logging in:

```powershell
curl -X POST http://localhost:5000/ingest/logs `
  -H "Content-Type: application/json" `
  -H "X-API-Key: <project-api-key>" `
  -d '{"projectId":"<project-id>","level":"error","message":"TypeError: Cannot read properties of undefined","source":"checkout-service"}'
```

`projectId` must belong to the same project as the API key.

---

## 5. Deployment notes

The project is set up for container hosting (it has been deployed to Railway):

- **API**: build `backend/Dockerfile.api`. It runs `prisma migrate deploy` on start.
- **Worker**: build `backend/Dockerfile.worker` as a separate service, and set `USE_QUEUE=true` on **both** the API and the worker.
- **Frontend**: build `frontend/Dockerfile` with the build arg `VITE_API_URL=<public API URL>`. Nginx serves the app and falls back to `index.html` for client-side routes.
- **PostgreSQL / Redis**: use managed services. For TLS Redis, set `REDIS_URL=rediss://...`.
- Add the frontend's public URL to `CORS_ORIGINS`.

Running migrations against production from the Railway CLI:

```powershell
railway login
railway link
railway shell
npx prisma migrate deploy
```
