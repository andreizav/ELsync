# Elsync — Specification (`SPEC.md`)

> Detailed normative V3 specification: `docs/spec.md` (read targeted sections via `rg -n`).  
> Active V3 roadmap & tickets (`V3-00`…`V3-31`): `docs/v3-refactor-plan.md` (inspect via `pnpm ticket V3-NN`).

## 1. Overview & Architecture (V3)

**Elsync** (`andreizav/ELsync`, default branch `main`) is a personal self-hosted automation server with an n8n-style DAG engine, Chat-First console, 3-tier memory/RAG, and worktree-isolated agent code generation. Default tenant: `owner`.

- **Workflow Engine:** DAG `Triggers → Actions → Destinations` (`Workflow`, `Node` with `TRIGGER | ACTION | DESTINATION`), exchanging `INodeExecutionData[]` (`json` ≤ 256 KB, heavy payloads by `file://` in `ELSYNC_ARTIFACTS_DIR`), `DeliveryReceipt`, Queue Mode (`workflow_runs`, `agent_worktree`, `chat_realtime`, `ingestion_pipeline`, `rag_compaction`), QuickJS/WASM user-code sandbox (`≤ 128 MB`, `≤ 30 s`).
- **Chat-First Console:** Read-Only Front-Agent by default, DB-First chat (2 DB writes per message, Socket.IO streaming in RAM), `agent_instructions` + `SubagentRouter`, git worktree codegen (`feat/workflow-*`, `feat/node-*`, `feat/setting-*`, `feat/chat-*`).
- **Security & Hard Constraints:** `Zero-Seed` (AES-256-GCM via `CryptoService`, SHA-256 MCP/API tokens, pino + `SecretScrubber`, `wrapExternalData()`, `AuthGuard` + `UserRoleGuard` + `@RequireAction`), `Action-First`, Smoke-Only UI for agent runs, 1 module/vertical slice per ticket.

## 2. Monorepo Stack & Modules

pnpm monorepo (`pnpm@12.4.1`, Node `>= 24.15.0`, Python `3.12`):

- **`packages/shared` (`@elsync/shared`):** Single source of truth for TypeScript + Zod contracts (`workflow.ts`, `node.ts`, `execution-data.ts`, `execution-snapshot.ts`, `flow.ts`, `run.ts`, `chat.ts`, `console.ts`, `agent.ts`, `instructions.ts`, `orchestrator.ts`, `mcp.ts`, `memory.ts`, `sandbox.ts`, `settings.ts`, `webhook.ts`, `realtime.ts`, `tenant.ts`, `auth.ts`, `alert.ts`, `device.ts`, `google.ts`, `stt.ts`, `api.ts`).
- **`apps/server` (NestJS + Prisma/PostgreSQL + Redis/BullMQ + Socket.IO + Qdrant):**
  Modules: `agents`, `ai-worker`, `alerts`, `app`, `audit`, `auth`, `chat`, `cli`, `common`, `database`, `devices`, `engine`, `integrations`, `logging`, `mcp`, `memory`, `nodes`, `preview`, `providers`, `realtime`, `redis`, `sandbox`, `secrets`, `security`, `settings`, `triggers`, `usage`, `workflows`, `worktrees`.
- **`apps/web` (Angular 22 Standalone/Signals + Tailwind + Material MDC + `@foblex/flow` + `@ngx-translate` RU/EN):**
  Features: `agent-job`, `alerts`, `archive`, `chat`, `command-chat`, `devices`, `overview`, `phone`, `publications`, `settings`, `workflows`, plus `/lab` UI-First bench.
- **`apps/ai-worker` (Python 3.12 FastAPI + `uv` + Faster-Whisper STT + embeddings):**
  `app/` + `tests/`, verified via `pytest`, `mypy --strict`, `ruff`.

## 3. Core Commands

- Quality gate: `pnpm gate` (`--int`, `--e2e`, `--e2e-full`, `--ci`) → `/tmp/elsync-gate.log`
- Static guards & ticket context: `pnpm guard`, `pnpm guard:fat`, `pnpm ticket V3-NN`
- Build / Typecheck / Tests / Lint: `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm lint:sh`, `pnpm format:check`
- Dev servers: `pnpm dev:bg`, `pnpm dev:status`, `pnpm dev:stop` (`scripts/dev.sh`)

## 4. Current Status & Next Vertical Slice

- **Completed (`V3-00`…`V3-19`, incl. `V3-11a/b/c`):** V3 contracts, Prisma schema (`owner`), server `workflows`/`nodes`, web V3 routes & phone console, Gemini/Claude CLI orchestrators, Queue Mode, DAG runner (`INodeExecutionData[]`), `flow.if`/`flow.merge`, trigger nodes, QuickJS sandbox, LLM Gateway v2 + token budgets, DB-First streaming chat, `agent_instructions` + `SubagentRouter`.
- **Next Target Slice:** **`V3-20` — MCP/API gateway & artifact sandbox** (`feat/v3-p2-mcp-gateway`), followed by Phase 3 RAG (`V3-21`…`V3-25`), Phase 4 UI (`V3-26`…`V3-27`), and Phase 5 legacy cleanup & E2E (`V3-28`…`V3-31`).
