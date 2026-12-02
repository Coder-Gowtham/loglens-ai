# LogLens AI — Documentation

LogLens AI is an AI-powered log monitoring and analysis platform. Applications send their logs to LogLens; each log is analysed by OpenAI, which returns a severity, category, summary, likely root cause and a suggested fix. Users browse, search and filter the results in a React dashboard.

## Documents

| Document | Read it when you want to… |
|----------|---------------------------|
| [SETUP.md](SETUP.md) | Install, configure and run the project (Docker or local dev) |
| [TECHNICAL.md](TECHNICAL.md) | Understand the architecture, data model, API, AI pipeline, caching and security |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | Fix a problem starting or running the project |

## At a glance

| | |
|---|---|
| **Backend** | Node.js 22, Express 5, TypeScript, Prisma 7 (PostgreSQL), ioredis, BullMQ, OpenAI SDK, Zod, JWT |
| **Frontend** | React 19, TypeScript, Vite 8, React Router 7 |
| **Infrastructure** | Docker Compose: PostgreSQL 16, Redis 7, API, worker, Nginx-served frontend |
| **Default URLs** | Frontend http://localhost:8080 (Docker) or http://localhost:5173 (dev) · API http://localhost:5000 |

## Quick start

```powershell
docker compose up --build
```

Then open http://localhost:8080, register, create a project and submit a log. See [SETUP.md](SETUP.md) for the details and prerequisites.
