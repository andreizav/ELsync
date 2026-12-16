# ELsync — Full Project Audit Report (`T-002`)

> Date: 2026-12-16 · Scope: Token hygiene, agent configs, V2→V3 runtime architecture, queues/DB, security, and dead-code/debt review (`Zero-Seed`).

## 1. Executive Summary

ELsync is already on the **V3 evolutionary architecture** (`V3-00`…`V3-19` completed, including `V3-11a/b/c`). Core token-budget protections, BullMQ retention policies, DB-First chat, Verify-Before-Delete, and security invariants are **implemented and covered by automated tests**.

**Applied immediately in `T-002`:**
- Created `.claudeignore` and `.geminiignore` (previously missing; only `.rgignore` existed) to keep `node_modules/`, `.angular/`, `dist/`, `generated/`, `.venv/`, `reports/ui/`, `docs/archive/`, lockfiles, logs, and worktrees out of agent context.
- Verified `git worktree prune` (0 stale worktrees).
- Confirmed all root rules and `.claude/skills/core/*` are already ultra-compact (496 lines total across 14 files).

## 2. Token Hygiene & Agent Configuration Audit

| Area | Status | Evidence / Metrics |
| :--- | :--- | :--- |
| Root instructions (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `SPEC.md`, `HANDOFF.md`) | **PASS** | `CLAUDE.md` 47L, `AGENTS.md` 33L, `GEMINI.md` 21L, `SPEC.md` 36L, `HANDOFF.md` ≤ 40L (well under 120–150L cap). |
| `.agents/rules/*.md` | **PASS** | 4 files: `elsync-core.md` (41L), `elsync-architecture.md` (40L), `elsync-conventions.md` (45L), `elsync-agents.md` (22L). |
| `.claude/skills/core/*/SKILL.md` | **PASS** | 4 compact skills (`delegation` 39L, `node-author` 61L, `settings-extender` 40L, `workflow-builder` 40L); no obsolete duplicates. |
| Context ignore files | **FIXED** | Added `.claudeignore` and `.geminiignore` mirroring `.rgignore` + `.gitignore` + worktree/log/secret exclusions. |
| Git worktrees & local branches | **WARN** | `git worktree prune` clean (1 active worktree `main`). **10 local feature branches** remain merged/uncleaned (`feat/token-diet-and-guards`, `feat/chat-*`, `chore/gitguardian-ignore-tests`, etc.) — require explicit user confirmation before `git branch -d`. |
| Oversized source files (`pnpm guard:fat`) | **DEBT** | 13 files > 700 lines; top 5: `worktree.service.ts` (1791L), `run-executor.service.ts` (1571L), `mock-backend.ts` (1252L), `cli-agent-runner.service.ts` (1086L), `chat-panel.component.ts` (1083L). |

## 3. Runtime Token Protection, DB/Queues, Contracts & Security Audit

| Check | Status | Implementation Evidence |
| :--- | :--- | :--- |
| Sliding Window + `rollingSummary` + Prompt Caching | **PASS** | `apps/server/src/chat/sliding-window.ts` (stable system contract + `rollingSummary` + last 6–9 turns). |
| 3-Tier Cascade (`local` → `fast` → `flagship`) | **PASS** | `packages/shared/src/console-core.ts`, `instructions.ts` (`tier: 1|2|3`), `OllamaAdapter` + `SubagentRouter`. |
| `token_budgets` (80% warn / 100% pause or local) | **PASS** | `apps/server/src/usage/token-budget.service.ts` & `.spec.ts` (`warnRatio: 0.8` → `budget.warning`, 100% → `budget.exceeded` `pause`/`local_model`). |
| DB-First Chat (≤ 2 writes/msg, Socket.IO RAM stream) | **PASS** | `apps/server/src/chat/chat-engine.service.ts` + `chat-realtime-queue.service.ts`. |
| Worktree Disk Logs (`file://`) & TTL Rotation | **PASS** | `apps/server/src/agents/agent-log.service.ts` & `.spec.ts` (`ELSYNC_LOG_TTL_DAYS`). |
| BullMQ `removeOnComplete` / `removeOnFail` | **PASS** | `workflow_runs` (200/200), `agent_worktree` (200/200), `chat_realtime` (`age: 3600/86400, count: 500`). |
| V2→V3 Contracts (`exposure`, `executionModel`, `DeliveryReceipt`) | **PASS** | `packages/shared/src/node.ts` (opt-in `exposure` closed by default), `run.ts` (`DeliveryReceipt`, `canDeleteSourceAfter`). |
| `WriteLedger` + SHA-256 Dedup + `MOVE_TO_CLOUD` + `PAUSED_ALERT` | **PASS** | `apps/server/src/triggers/write-ledger.service.ts`, `engine/move-to-cloud.ts`, `engine/run-executor.service.ts`, `alerts/alert-resolver.ts`. |
| Docker `127.0.0.1` Binding | **PASS** | `docker/docker-compose.yml` binds Postgres (`5432`), Redis (`6379`), Qdrant (`6333`), Server (`3000`) strictly to `127.0.0.1`. |
| `AES-256-GCM` Secrets & Prompt-Injection Guard | **PASS** | `apps/server/src/secrets/crypto.service.ts` (`aes-256-gcm`); `wrapExternalData()` across chat, alerts, webhooks, MCP, agents. |
| Google Drive `drive.file` Scope | **PASS** | `apps/server/src/integrations/google/google-oauth.service.ts` & `google-drive.service.spec.ts`. |
| Gemini Interactions API (no `generateContent`) | **PASS** | `apps/server/src/usage/adapters/gemini-interactions.adapter.ts` (`/v1beta/interactions`, verified by `adapters.spec.ts`). |
| Qdrant Dimension Mismatch Protection | **PASS** | `apps/server/src/memory/memory.service.ts` & `.spec.ts` (asserts `EMBEDDING_DIM` and `Cosine` metric). |

## 4. Prioritized Remediation Plan (Next Tickets)

1. **`V3-20` (Immediate Next Slice):** Complete MCP/API gateway & artifact sandbox (`feat/v3-p2-mcp-gateway`, `/artifacts/upload`, `artifactIds` in `/actions/:slug/invoke`).
2. **Branch Hygiene (User-Confirmed):** Prune the 10 merged local branches (`git branch -d ...`) after owner confirmation.
3. **Boy-Scout Decomposition (`pnpm guard:fat`):** Extract cohesive helpers from `worktree.service.ts`, `run-executor.service.ts`, `mcp-tools.service.ts`, and `chat-panel.component.ts` incrementally when touched by `V3-20`…`V3-27`.
4. **Phase 3–5 Completion:** Implement 3-Tier RAG (`V3-21`…`V3-25`), Schema-Driven node inspector (`V3-26` `uiSchema`), and remove V2 legacy aliases (`V3-28`).
