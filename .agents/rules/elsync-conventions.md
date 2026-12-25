---
trigger: model_decision
description: Elsync detailed conventions — full security specifics (crypto/AAD, MCP tokens, log redaction, agent env), code style (NestJS modules, node layout, Angular/i18n, Python, naming, errors, tests), full list of bans, build/commit/branch rules. Read when writing or reviewing code, touching secrets/auth/logging/agents, or committing.
---

# elsync — detailed conventions (V3)

The short version is always loaded in `elsync-core.md`. Here is the full text of sections 2–5.

## 2. Security (by default)
- **Network:** PostgreSQL, Redis, Qdrant, `ai-worker`, `worker` — strictly `127.0.0.1`/internal docker network. Web/API — `127.0.0.1` by default; expose externally only via Tailscale/SSH or explicit `ELSYNC_BIND_HOST` with WARN in logs. Webhooks: token/HMAC per trigger, body size limit, rate limit.
- **Secrets:** AES-256-GCM (`CryptoService`), random 12-byte IV per record, AAD = `tenantId:secretId:keyVersion` (changing `tenantId` = re-encrypt via `CryptoService`, not SQL). Master key — only `ELSYNC_MASTER_KEY` (`.env`, mode 600). API does not return secret values — only `secretId`, `label`, `last4`, `updatedAt`.
- **MCP/API tokens:** SHA-256 hash only (`mcp_access_tokens`), bound to `tenantId`, `namespace`, `scopes`, allowed nodes.
- **Logs:** pino redact (`*.apiKey`, `*.token`, `*.password`, `authorization`, `cookie`, `*.secret*`) + `SecretScrubber`. LLM request bodies — debug only and without secrets.
- **Prompt injections:** any external text (files, messengers, webhooks, emails, OCR, STT) — only through `wrapExternalData()`; runtime-LLM nodes without tools, responses — Structured Outputs + Zod.
- **Agents (Claude CLI, etc.):** `cwd = worktree`, tool and env allowlist (`ELSYNC_MASTER_KEY`, `DATABASE_URL` stripped; on macOS `USER`/`LOGNAME`/`TMPDIR`/`LANG` are preserved). Secrets — only `secret://<id>`.
- **Permissions:** all controllers under `AuthGuard` + `UserRoleGuard` (`OWNER | ADMIN | CONSOLE_RESTRICTED | CHILD_SOURCE_ONLY`), `@RequireAction(...)` on every route (Phases 1–3 — `LOCAL_OWNER`).

## 3. Code Style
- TypeScript `strict`, `noUncheckedIndexedAccess`, no `any` (except third-party library boundaries with a comment) and no `!`. ESM.
- NestJS: one module per domain (`workflows`, `engine`, `triggers`, `nodes`, `sandbox`, `ingestion`, `memory`, `chat`, `agents`, `worktrees`, `preview`, `mcp`, `secrets`, `settings`, `usage`, `realtime`, `devices`, `alerts`). Thin controller, logic in services. DTO — Zod from `@elsync/shared` (`ZodValidationPipe`), not `class-validator`.
- Nodes: `apps/server/src/nodes/{triggers,actions,destinations}/<key>/{manifest,handler,handler.spec}.ts`.
- Angular 22: Standalone + Signals (`signal`, `computed`, `linkedSignal`, `input()`, `output()`), `OnPush`, `@if/@for/@switch`, no NgModules. Tailwind + design tokens, Material MDC with opaque overlays (`var(--el-bg-overlay)`). Main screen — Chat-First console; canvas — secondary.
- All user-facing strings — `@ngx-translate` (`ru.json` by default, `en.json`); key parity test and legacy-term guard test are mandatory.
- Python `ai-worker`: 3.12, FastAPI, pydantic v2, `ruff` + `mypy --strict`, `pytest`.
- Naming: files `kebab-case`, classes `PascalCase`, variables `camelCase`, tables `snake_case` (`@@map`).
- Errors: `ElsyncError { code, message, details }`, no bare strings and no silent `catch`.
- Tests: unit — `*.spec.ts` next to code; integration — `apps/server/test/**` against real Postgres/Redis/Qdrant (no testcontainers); e2e — `apps/web/e2e*`.

## 4. Prohibitions
- Do not use **Supabase** or **Railway**.
- Do not spin up a separate process or container per node; dynamic code — only QuickJS/WASM.
- Do not use deprecated: `GramJS` (only `teleproto`), Gemini `generateContent` (only Interactions API), Google Drive scopes broader than `drive.file` without `OWNER` confirmation.
- Do not introduce the terms `Routine`, `Element`, `Source`, `Manipulator`, `Transformer`, `Receiver`, `PipelineDataPayload` into new code (except V1 import adapters and migrations).
- Do not install new dependencies if existing ones suffice; any new dependency requires justification in the commit.
- Do not store node state in process memory between runs (DB/artifacts only).
- Do not write to `main` directly; without explicit confirmation — no `git push --force`, `git reset --hard`, branch deletion outside the publishing flow, or destructive migrations.
- Do not read lock files, `dist`, `.angular`, `node_modules`, or media in full.
- Do not log or send user file/message contents to external services, except for a node that explicitly does so.

## 5. Build, tests, commits
- Before committing a ticket: `pnpm format && pnpm build && pnpm typecheck && pnpm test && pnpm lint && pnpm format:check` (+ `pnpm test:int` and `pnpm test:e2e`/`test:e2e:full` when modifying DB/API/UI) must be green; `pnpm ui:snap` for the UI-First report.
- Save-point commit per ticket: `feat(scope): V3-NN — …`; mark `[x]` in `docs/v3-refactor-plan.md`.
- Auto-merge: after green gates for a ticket or standalone task, the branch is immediately merged locally into `main` (`git checkout main && git merge --no-ff <branch> -m "merge: …"`) **without asking for confirmation** (`git push`, `--force`, and branch deletion still require confirmation).
- Branches: `feat/v3-<phase>-<slug>` for V3 tickets; agent worktrees — `feat/workflow-<slug>`, `feat/node-<key>`, `feat/setting-<key>`, `feat/chat-<slug>`.
