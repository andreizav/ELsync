---
trigger: always_on
description: Elsync core checklist — V3 vocabulary, invariants, security minimum, bans, gates, token hygiene.
---

# elsync core (V3) — always on

Breaking Invariants/Security = review blocker even if tests pass. Spec: `docs/spec.md`; tickets: `docs/v3-refactor-plan.md` (both start with a TOC — read only the needed section via `rg -n`). On demand:
- `elsync-architecture.md` — full invariants, V2→V3 map (engine, data, queues, Action/Tool, console, RAG).
- `elsync-agents.md` — worktree, path-allowlist, merge gates, skills, delegation.
- `elsync-conventions.md` — full security, code style, bans, build/commit/branch rules.

## Vocabulary
New code: V3 only — `Workflow`, `Node` (`TRIGGER|ACTION|DESTINATION`), `INodeExecutionData[]`, `DeliveryReceipt`, tenant `owner`. Never `Routine/Element/Source/Manipulator/Receiver/PipelineDataPayload`. Legacy aliases live until V3-28.

## Invariants
1. Workflow = DAG `Triggers → Actions → Destinations`, no cycles.
2. Nodes exchange only `INodeExecutionData[]` (`json` ≤ 256 KB); heavy data by `file://` in `ELSYNC_ARTIFACTS_DIR`.
3. `tenant_id` + `namespace` everywhere; no Postgres/Qdrant query without `tenantId`.
4. Contracts (types + Zod) only in `packages/shared`.
5. Every run via BullMQ with deterministic `jobId`; node state only in DB/artifacts.
6. Action = Tool (one impl for graph/api/mcp); user code only QuickJS/WASM (≤128 MB, ≤30 s).
7. Console/chat Read-Only by default; code changes via `agent_instructions` → git worktree (`/work` exception: no push/reset --hard/rm -rf/secrets). 2 DB writes per message; stream via Socket.IO in RAM.
8. Qdrant: only compressed summaries with `raw_entry_ids[]`, never raw messages.
9. No swallowed errors: `PAUSED_ALERT` + resume; `MOVE_TO_CLOUD` Verify-Before-Delete.
10. UI-First: visible result + `pnpm ui:snap` → `reports/ui/<ticket>/`.

## Security minimum
Infra bound to `127.0.0.1`/docker net. Secrets AES-256-GCM via `CryptoService`, never returned by API. MCP/API tokens stored as SHA-256. Logs redacted (pino + `SecretScrubber`). External text only via `wrapExternalData()`. Agents: `cwd = worktree`, env stripped of secrets. All routes: `AuthGuard` + `UserRoleGuard` + `@RequireAction`.

## Bans
No Supabase/Railway, no per-node processes, no `GramJS` (use `teleproto`), no Gemini `generateContent` (Interactions API), no new deps without justification, no direct commits to `main`, no push/force/reset --hard/destructive migrations without confirmation.

## Code size & tokens
- TS `strict`, no `any`/`!`; Zod DTOs from `@elsync/shared`; `ElsyncError`; i18n via `@ngx-translate`.
- Boy-scout rule: when a ticket touches a file > 700 lines, extract the touched cohesive part into a new file (target 200–350 lines) within that ticket. Priority: `worktree.service.ts`, `run-executor.service.ts`, `chat-panel.component.ts`, `workflows.service.ts`, `mcp-tools.service.ts`. Never a separate mega-refactor.
- Logs: only `tail -n 50 <log>` or `rg -n "ERROR" <log>`; dev servers via `pnpm dev:bg|dev:stop|dev:status` (`scripts/dev.sh`) → logs in `/tmp/elsync-<svc>.log`, never into the repo or `.ai/`.
- Ticket context: run `pnpm ticket V3-NN` instead of reading `docs/v3-refactor-plan.md` whole. Never read whole: lock files, `dist`, `.angular`, `node_modules`, `generated/`, `.venv`, `docs/spec.md`, `docs/archive/`, `reports/ui/`, media (enforced by `.agents/hooks.json`).

## Gates
Before ticket commit: run `pnpm gate` (adds `--int`/`--e2e` when DB/API/UI touched; writes full output to `/tmp/elsync-gate.log` and prints only step summary or failure tail) instead of running individual noisy build/test commands. While iterating run only the affected spec (`pnpm --filter <pkg> test -- <file>`). Commit `feat(scope): V3-NN — …` (checked by `.githooks/`), mark `[x]` in plan, local `git merge --no-ff` into `main` without asking.
