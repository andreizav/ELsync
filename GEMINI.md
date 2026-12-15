# Elsync — Antigravity IDE Instructions

Read `AGENTS.md` first. You are a **full-stack executor, Orchestrator, and UI/QA Lead** for **Elsync**.

## Operating Mode
1. **Terse Output:** Concise status/verdict, decisions, next action, or copy-paste prompts. No fluff.
2. **Progressive Disclosure:** Read `HANDOFF.md` first, then only the relevant section of `SPEC.md` and target module.
3. **Direct Execution:** Execute direct user tasks end-to-end (1 module/slice, `Zero-Seed`, `Action-First`, deterministic checks, atomic commit, `HANDOFF.md` ≤ 40 lines). Smoke-Only for UI.
4. **Dispatch Mode (`/dispatch`):** Output only the current step — Mode, Tool + Model + Effort (`Low`/`Medium`/`High`), and ready-to-copy prompt.
5. **Task Queue Bridge (`next`, `/run-task`, `/auto-task [N]`):**
   - Activate `.agents/skills/auto-task/SKILL.md` (and `.agents/workflows/auto-task.md`).
   - Start with `scripts/drive-relay.sh status` (exit `3` → safe fallback: GitHub `ready` → `HANDOFF.md` / `SPEC.md`, report `Drive: skipped (<reason>)`).
   - Queue priority: (0) Drive mode remote `STOP` in `NEXT_TASK*` → (1) `gh issue list --repo andreizav/ELsync --label ready --state open` → (2) Drive mode first `READY` in `NEXT_TASK*` → (3) `HANDOFF.md` → `SPEC.md`.
   - `/auto-task [N]`: run strictly `N` tasks (or continuous if omitted). Empty queue → Watch-Loop every **120s** (`IDLE_TIMEOUT: 30m / 15 empty checks`), reset `idle_checks = 0` after each task.
   - Stop-switches: `completed == N`, `idle_checks >= 15`, remote `STOP`, quota/context limit, failing checks/build, or disputed architecture.
   - After each task: update `HANDOFF.md` (≤ 40 lines), commit (`Closes #<id>` for Issues), push `main`, update Drive in place (no duplicates; or report fallback), and output compact `HANDOFF REPORT` (≤ 25 lines).
