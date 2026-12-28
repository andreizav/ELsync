# elsync — Rules for Claude Code and Antigravity IDE (V3)

> Core rules (V3 invariants, Queue Mode, QuickJS, 3-Tier RAG, Chat-First, UI-First, security, prohibitions) — single source of truth:
@.agents/rules/elsync-core.md

> Detailed task-specific rules (read as needed): `.agents/rules/elsync-architecture.md`, `.agents/rules/elsync-agents.md`, `.agents/rules/elsync-conventions.md`.

> Project documentation (read only the relevant section via `rg -n`, not in full; active ticket is in `.ai/tasks.md`; logs — only `tail -n 50` / `rg -n "ERROR"`, dev servers — `pnpm dev:bg` / `dev:stop` / `dev:status` (`scripts/dev.sh`), logs in `/tmp/elsync-*.log`):
> - V3 specification (contracts `INodeExecutionData`, nodes, Queue Mode, sandbox, RAG, DB, API, UI): `docs/spec.md`
> - V3 refactoring plan (tickets `V3-00`…`V3-31`, Git revision, V2 → V3 map): `docs/v3-refactor-plan.md`
> - V2 archive (spec, plan `U01`–`U09`; operational CLI/preview/deploy details are normative from here): `docs/archive/`

## Project in one paragraph
**elsync** — a personal home server with an n8n-style core: DAG workflows (`Workflow`: `Triggers → Actions → Destinations`, batches `INodeExecutionData[]`, Queue Mode main/worker, QuickJS sandbox), Chat-First control panel (voice/text, Read-Only Front-Agent), 3-tier memory (Transit → Raw Archive → compressed RAG in Qdrant), agentic code generation in `git worktree`, and device fleet. Default tenant is `owner`.
pnpm monorepo: `apps/web` (Angular 22 + Standalone/Signals + Tailwind + Material MDC + `@foblex/flow` + `@ngx-translate` RU/EN), `apps/server` (NestJS + Prisma/PostgreSQL + Redis/BullMQ + Socket.IO + Qdrant + AES-256-GCM + MCP gateway), `apps/ai-worker` (Python 3.12 FastAPI + Faster-Whisper STT + multilingual-e5-base ONNX), `packages/shared` (Zod + TypeScript `@elsync/shared`).

## Commands
| Task | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Full silent gate | `pnpm gate` (`--int`, `--e2e`, `--e2e-full`, `--ci`) → log `/tmp/elsync-gate.log` |
| Static guard / ticket | `pnpm guard`, `pnpm guard:fat`, `pnpm ticket V3-NN` |
| Build / types / tests | `pnpm build`, `pnpm typecheck`, `pnpm test` (iteratively — single spec: `pnpm --filter <pkg> test -- <file>`) |
| ai-worker tests separately | `pnpm --filter ai-worker test` |
| Integration tests | `pnpm test:int` — real PostgreSQL/Redis/Qdrant (`ELSYNC_TEST_*`; stack `elsync-dev`, ports 15432/16379/16333) |
| E2E web | `pnpm test:e2e` (mocks) / `pnpm test:e2e:full` (real stack + preview) |
| Lint and format | `pnpm lint`, `pnpm lint:sh`, `pnpm format` / `pnpm format:check` |
| Dev infrastructure | `docker compose --env-file .env -f docker/docker-compose.yml up -d postgres redis qdrant` |
| Migrations / secrets | `pnpm --filter server prisma:migrate` (`prisma:deploy`), `pnpm --filter server secrets:rotate` |
| Dev servers | `pnpm dev:bg` / `pnpm dev:status` / `pnpm dev:stop` (`scripts/dev.sh`) |

Do not invent commands that are not in `package.json`: check `scripts` first. Subagent `.claude/agents/gate-bot.md` is available to run heavy checks in an isolated context.

## Workflow (SDD + Audit-Verified Refactoring + UI-First)
1. **DO NOT tear down the working core:** V3 refactoring is evolutionary (`RENAME` migrations and temporary aliases; cryptography/OAuth/tests are preserved).
2. **One task = one branch** `feat/v3-<phase>-<slug>` from fresh `main` (`pnpm ticket V3-NN` to load the task slice).
3. **UI-First:** visible result (`pnpm dev:ui` / `pnpm dev` on `127.0.0.1:4200` or `/lab`); screenshots `pnpm ui:snap` → `reports/ui/<ticket>/`; include a "What to see" line in the report.
4. **After each ticket/task:** green `pnpm gate` (+ `--int` / `--e2e` when DB/API/UI changes), commit `feat(scope): V3-NN — ...`, mark `[x]` in `docs/v3-refactor-plan.md`, and **automatic local `git merge --no-ff` to `main` without confirmation** (`git push`, `--force`, branch deletion — only with confirmation).
5. Do not "fix" a failing test by deleting the assertion. Migrations with 🔒 — only after confirmation.

## Report format
Compact, without code dumps. Summary: branch + commit, changes (file — essence), deviations and reasons, exact check/test counts.

## Shared Constitution & Queue Bridge (Servel Standard)
- Read `AGENTS.md` for shared constraints (`Zero-Seed`, `Action-First`, Smoke-Only UI, peer-to-peer handoff, routing matrix, mandatory worker availability banner).
- **Queue (`next` / `/run-task` / `/auto-task [M]`):** check `~/.agents/skills/project-init/scripts/drive-relay.sh poll` (exit `3` → safe fallback without Drive, report `Drive: skipped (<reason>)`), then `gh issue list --repo andreizav/ELsync --label ready --state open` → Drive `projects/elsync/inbox/` (`18fsY3VNU47FpyCokQaI_sbM1PRiRlKZp`, atomic `claim` → `done`) → `HANDOFF.md` / `SPEC.md`.
- After each verified ticket: update `HANDOFF.md` (≤ 40 lines), make an atomic commit (`Closes #<id>` for Issues), merge/push `origin/main`, move Drive task to `done/` + sync `HANDOFF.md` in place (`~/.agents/skills/project-init/scripts/drive-relay.sh push HANDOFF.md`, no duplicates; or report `Drive: skipped (<reason>)`), and include `Workers: Claude=<...> · Local=<...>` in `HANDOFF REPORT`.
