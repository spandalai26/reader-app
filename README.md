# Reader

A cross-platform, local-first multi-format RSS reader, read-it-later archive, newsletter inbox, and podcast/video aggregator.

## Core Principles

- **Chronological Integrity:** Feeds render strictly in reverse-chronological order (`published_at DESC`) with no algorithmic ranking or suggested feeds.
- **Zero Lock-In & Local-First:** Core reading, organization, and full data export (OPML 2.0 + JSON/ZIP archives) work without mandatory third-party OAuth sign-ups.
- **Dual-Mode Authentication:** Supports both zero-friction single-user local/self-hosted mode (`AUTH_MODE=local`) and multi-user session/Bearer token authentication (`AUTH_MODE=multi_user`).

## Repository Structure

```text
apps/
  api/          # Hono + PostgreSQL REST API, migrations, auth, export/archive
  web/          # Vite + React 19 Web/PWA client
packages/
  core/         # Platform-agnostic OpenAPI contract, generated types, and Zod schemas
tests/
  fixtures/     # Deterministic RSS, Atom, podcast, YouTube, newsletter, HTML, and OPML fixtures
```

## Prerequisites

- **Node.js 24+** (uses native TypeScript execution for `node --test`)
- **Docker** (for local PostgreSQL 17 and Mailpit SMTP test sink)

## Getting Started

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Defaults in `.env.example` match `docker-compose.yaml` (PostgreSQL 17 on host port `5433`, `AUTH_MODE=local`, API port `3000`).

3. **Start local infrastructure (PostgreSQL 17 + Mailpit):**
   ```bash
   docker compose up -d
   ```
   PostgreSQL automatically applies `apps/api/migrations/0001_init.sql` on first startup. Mailpit exposes SMTP on port `1025` and its web UI on `http://localhost:8025`.

4. **Run the development servers:**
   ```bash
   npm run dev:api
   npm run dev:web
   ```

## Scripts

| Command | Description |
| --- | --- |
| `npm run lint` | Run Biome lint & format checks across the monorepo |
| `npm run typecheck` | Build `@reader/core` and typecheck all workspaces |
| `npm run build` | Build `@reader/core`, `@reader/api`, and `@reader/web` |
| `npm test` | Run unit and integration tests across all workspaces |
| `npm run generate:openapi` | Regenerate TypeScript types from `packages/core/openapi.yaml` |

## Database Migrations

SQL migrations live under `apps/api/migrations/` with matching rollback scripts in `apps/api/migrations/down/`. Both forward and rollback migrations are verified in GitHub Actions CI (`.github/workflows/ci.yml`).
