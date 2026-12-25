---
trigger: model_decision
description: Elsync agent changes and delegation — git worktree layout, path-allowlist, merge gates, post-merge steps, skills and 3-tier subagent delegation. Read when working on worktrees, agent_instructions, CLI orchestrators, skills or subagents.
---

# elsync — Agent Changes and Delegation (V3)

Read when working with git worktree, `agent_instructions`, CLI orchestrators, skills, and subagents. Core rules — `elsync-core.md`.

## 6. Git worktree (agent changes)
- Directory: `$ELSYNC_WORKTREES_DIR/<kind>-<slug>` (outside the repository). One worktree per scenario/node/setting/chat task.
- Dependencies: `pnpm install --frozen-lockfile --prefer-offline`. Lockfile modification = confirmation request.
- **Path-allowlist** (source of truth — `agentPathAllowlist(kind)` in `@elsync/shared`): `apps/server/src/nodes/**`, `apps/web/src/app/nodes/**`, `packages/shared/src/nodes/**`, `config/settings/definitions/**`, `apps/web/src/assets/i18n/**`, `.claude/skills/workflows/**` and their tests; `CHAT_FILE_WRITE` — `.claude/skills/**`, `docs/**`, `README.md`, `reports/**`. Everything else — `CONFIRM` card with diff. (Before V3-08, V2 paths apply: `elements/**`, `.claude/skills/routines/**`.)
- Pre-merge gates: build + typecheck + test in worktree, allowlist, no migrations/secrets, `git merge --no-ff` without conflicts (otherwise rebase onto fresh `main` and retry). Breaking `main` after merge → auto-`git revert` + Alert.
- Post-merge: `.claude/skills/workflows/<slug>/SKILL.md`, selective indexing in Qdrant, restart (`scripts/deploy.sh` / exit code 75, including `worker`), `git worktree remove` + `git branch -d`.

## 7. Skills and 3-tier delegation
- Orchestration skills — `.claude/skills/core/{workflow-builder,node-author,settings-extender,delegation}/SKILL.md` (before V3-08 — `routine-builder`, `element-author`).
- **Tier 1 — local (Ollama / LM Studio, $0):** search/summarization, `rollingSummary`, RAG compaction, JSON/MD formatting, embeddings, standard alerts.
- **Tier 2 — fast cloud (Gemini Flash, Claude Haiku):** code slices, unit tests, Zod/OpenAPI, `README`/`SKILL.md`/i18n drafts, isolated modules.
- **Tier 3 — orchestrator (Claude CLI / flagships):** architecture, cross-file refactoring, migrations, sandbox, crypto, subagent output acceptance, final gates.
- Fallback/escalation: unavailability or validation/test failure → next tier. Every call — `token_usage` (`provider`, `model`, `tier`, `workflowId`/`jobId`/`agentInstructionId`, tokens, `costUsd`) and `token_budgets` check.
