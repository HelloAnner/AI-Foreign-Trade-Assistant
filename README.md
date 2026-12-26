# AI Foreign Trade Assistant（外贸获客 Agent 作战台）

Pure TypeScript full-stack agentic customer acquisition platform based on the Gate-0 confirmed architecture (`FJM9VELK`):

- **Runtime**: Next.js 15 + React 19 + Tailwind CSS + Node.js 22+ (100% TypeScript)
- **Agent Engine**: `@mariozechner/pi-agent-core` + `@mariozechner/pi-ai` wrapped by a deterministic outer skeleton (step/timeout budgets, JSONL trace logging, SSE streaming, strict Zod contract with 1 automatic self-repair turn)
- **Storage**: Local `data/` File Workspace Database (one company per folder `data/companies/<root_domain>/`, atomic temp-file swaps, per-domain async mutex lock, versioned migrations & rollback, <50ms in-memory index, 3-tier cache & `scanned-domains.jsonl` ledger)
- **Security**: AES-256-GCM encrypted credentials vault (`data/config/secrets.enc.json`), mandatory API response masking, HttpOnly JWT sessions, and revocable Booth QR H5 tokens
- **Real-time**: In-process async task queue + SSE event bus with `Last-Event-ID` ring-buffer replay

## Monorepo Layout

- `packages/shared` (`@fta/shared`): Canonical Zod schemas for all 12 core business entities (`accounts`, `dmu_contacts`, `evidence`, `expo_batches`, `radar`, `sequences`, `messages`, `icp`, `assets`, `tasks`, `cache`, `config`), DMU classification & 85/55 email gates, secret/demo masking, domain normalization, and OpenAPI 3.1 contract.
- `packages/core` (`@fta/core`): Local `data/` file DB, migration/rollback runner, 3-tier cache, AES-256-GCM vault, auth service, Page 10 multi-provider router, Pi Agent outer skeleton, async task queue, and SSE event bus.
- `apps/web` (`@fta/web`): Next.js 15 App Router API endpoints, SSE stream endpoint (`/api/events`), OpenAPI contract (`/api/openapi`), and Page 10 Provider Hub UI (`/settings/providers`).

## Quickstart

```bash
cp .env.example .env
npm install
npm run db:migrate
npm run dev
```

## Verification Commands

```bash
npm run typecheck
npm run test
npm run build
```
