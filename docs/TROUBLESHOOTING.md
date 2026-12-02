# Troubleshooting

Problems you may hit when starting or running LogLens AI, with the fix for each.

---

## Docker: "cannot connect to the Docker API"

```text
failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine ...
The system cannot find the file specified.
```

**Cause:** Docker Desktop isn't running.

**Fix:** start Docker Desktop and wait until it says "Engine running":

```powershell
Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"
docker info
```

To start it automatically, enable *Settings → General → Start Docker Desktop when you sign in*.

---

## Build fails with "invalid file request Dockerfile"

```text
ERROR: invalid file request Dockerfile.api
target backend: failed to solve: failed to read dockerfile
```

**Cause:** the project's files are marked as **OneDrive cloud placeholders** (Windows reparse points). This happens when a folder was synced by OneDrive or copied out of a OneDrive folder. Docker's build can't read these files, even though editors and git can.

**Check:**

```powershell
Get-ChildItem -Recurse -File -Attributes ReparsePoint |
  Where-Object FullName -notmatch '\\node_modules\\|\\\.git\\' |
  Select-Object FullName
```

**Fix:** keep the project outside OneDrive, and rewrite the affected files as plain files. This PowerShell snippet copies each file's bytes, checks the hash, and replaces the original:

```powershell
$files = Get-ChildItem -Recurse -File -Force -Attributes ReparsePoint |
  Where-Object FullName -notmatch '\\node_modules\\|\\\.git\\'
foreach ($f in $files) {
  $p = $f.FullName; $tmp = "$p.plaincopy"
  [IO.File]::WriteAllBytes($tmp, [IO.File]::ReadAllBytes($p))
  if ((Get-FileHash $tmp).Hash -eq (Get-FileHash $p).Hash) {
    Remove-Item $p -Force; Rename-Item $tmp $f.Name
  } else { Remove-Item $tmp -Force; "Skipped: $p" }
}
```

---

## "Bind for 0.0.0.0:XXXX failed: port is already allocated"

**Cause:** another container or program already uses that port on your machine (for example another project's Redis on 6379).

**Find it:**

```powershell
docker ps --format "table {{.Names}}\t{{.Ports}}"
netstat -ano | findstr :6380
```

**Fix, one of:**

- Stop the other container: `docker stop <name>`
- Change LogLens's **host** port in `docker-compose.yml` (left side of `"HOST:CONTAINER"`). Only tools on your machine use it; containers keep talking on the internal port. If you change Redis or Postgres, update `REDIS_PORT` / `DATABASE_URL` in `backend/.env` for local dev.

LogLens already uses **6380** for Redis to avoid clashing with other projects on 6379.

---

## Local dev connects to the wrong PostgreSQL ("Database `loglens` does not exist")

**Cause:** another PostgreSQL is answering on the port in your `DATABASE_URL`. This machine has a PostgreSQL installed directly on Windows (service `postgresql-x64-18`) on the default port **5432**. That's why LogLens publishes its Docker Postgres on **5433**.

**Fix:** make sure `backend/.env` uses `localhost:5433`:

```dotenv
DATABASE_URL=postgresql://postgres:password@localhost:5433/loglens
```

**Check what's listening on a port:**

```powershell
Get-NetTCPConnection -LocalPort 5432 -State Listen | ForEach-Object { (Get-Process -Id $_.OwningProcess).Name }
```

---

## Backend logs `getaddrinfo ENOTFOUND redis` (or `postgres`)

**Cause (Docker):** a container failed to join the Compose network, usually after a failed start such as a port conflict. Services that started fine can't resolve its name.

**Fix:** recreate the stack:

```powershell
docker compose down
docker compose up -d
```

**Cause (local dev):** `backend/.env` contains `REDIS_HOST=redis` or `@postgres:5432`. Those names only exist inside Docker. For `npm run dev`, use `127.0.0.1` / `localhost` and the host ports (Redis `6380`, Postgres `5433`).

---

## `ECONNREFUSED 127.0.0.1:6379` in local dev

The backend defaults to Redis port 6379, but LogLens's Redis is published on **6380**. Add `REDIS_PORT=6380` to `backend/.env`.

---

## API exits with "Invalid environment variables"

A required variable is missing from `backend/.env`: `DATABASE_URL`, `JWT_SECRET` or `OPENAI_API_KEY`. The error lists which ones. See [SETUP.md](SETUP.md#3-environment-variables).

---

## Logs stay `pending` forever

| Situation | Fix |
|-----------|-----|
| `USE_QUEUE=true` on the API but the worker isn't running | Start it: `npm run worker`, or check `docker compose logs worker` |
| Worker logs `Queue disabled. Worker not started.` while the API has `USE_QUEUE=true` | Set `USE_QUEUE=true` for the worker as well (in Docker both read `backend/.env`) |
| Direct mode and the API restarted during analysis | Open the log and click **Analyze again** |
| Managed Redis "max requests limit exceeded" | Upgrade the Redis plan or set `USE_QUEUE=false` |
| Many logs submitted at once | The worker caps AI jobs at `AI_MAX_JOBS_PER_MINUTE` (default 60); the rest wait their turn. Raise it if your OpenAI limits allow |

---

## The dashboard shows "Reconnecting" instead of "Live"

The live update stream (`GET /events`) isn't connected. The dashboard keeps retrying with backoff (2 s up to 30 s), and meanwhile refreshes every 10 seconds while logs are being analysed, so nothing is lost.

- Check the API is up: `curl http://localhost:5000/health`
- Behind a reverse proxy, make sure it doesn't buffer or time out streaming responses. The API already sends `X-Accel-Buffering: no` and a heartbeat every 25 s.
- More than 5 open dashboard tabs for the same user get `429` on the extra streams. Close some tabs.

---

## A log says "Not analyzed"

It's an `info` log. Those aren't analysed automatically, to save AI cost (`AI_SKIP_INFO_LOGS=true`). Open it and click **Analyze now**, send it as `warning`/`error`, or set `AI_SKIP_INFO_LOGS=false` to analyse everything.

Clients of `POST /ingest/logs` that don't send a `level` get `info`.

---

## An analysis says it was "reused"

The same error (same level, source and message once IDs, numbers and timestamps are removed) was analysed for you within the last `AI_REUSE_WINDOW_HOURS`, so the earlier result was copied instead of calling OpenAI. Click **Analyze again** for a fresh result, or set `AI_REUSE_WINDOW_HOURS=0` to turn reuse off.

---

## Logs go to `failed`

Expand the log card: `errorMessage` holds the reason. Common causes:

- Invalid or out-of-credit `OPENAI_API_KEY` (401/429 from OpenAI). Test it with `npx tsx src/test-openai.ts` in `backend/`.
- Network or firewall blocking `api.openai.com`.

Fix the cause, then open the log and click **Try again**.

---

## Browser shows a CORS error

The frontend's origin isn't in `CORS_ORIGINS`. Add it (comma-separated, exact scheme, host and port), then restart the API.

---

## "Too many requests, please try again later" (429)

Limits per 15 minutes: 1000 requests per signed-in user, 100 per IP for anonymous requests. Login/register allow 5 attempts per minute. Wait for the window to reset, or restart the API (the counters are kept in memory). The `RateLimit-Policy` response header shows which limit applied.

---

## Prisma errors after pulling new code

```powershell
cd backend
npm install            # also runs prisma generate
npx prisma migrate deploy
```

In Docker, rebuild: `docker compose up -d --build`.

---

## Start completely fresh (deletes all data)

```powershell
docker compose down -v
docker compose up --build
```

`-v` removes the `postgres_data` volume: every user, project and log is deleted.
