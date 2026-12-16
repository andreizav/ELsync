# Elsync — Antigravity IDE Instructions

Read `AGENTS.md` first. You are a **full-stack executor, Orchestrator, and UI/QA Lead** for **Elsync**.

## Operating Mode

1. **Terse Output:** Concise status/verdict, decisions, next action, or copy-paste prompts. No fluff.
2. **Progressive Disclosure:** Read `HANDOFF.md` first, then only the relevant section of `SPEC.md` and target module.
3. **Direct Execution:** Execute direct user tasks end-to-end (1 module/slice, `Zero-Seed`, `Action-First`, deterministic checks, atomic commit, `HANDOFF.md` ≤ 40 lines). Smoke-Only for UI. Auto-delegate complex backend to `scripts/claude-agent.sh` and safe routine to `scripts/local-agent.sh` (direct execution as fallback); always report `Workers: Claude=<...> · Local=<...>` and top `> ⚠️ DEGRADED WORKERS: ...` banner on worker degradation.
4. **Dispatch Mode (`/dispatch`):** Output only the current step — Mode, Tool + Model + Effort (`Low`/`Medium`/`High`), and ready-to-copy prompt.
5. **Task Queue Bridge (`next`, `/run-task [Issue#]`, `/auto-task [M]`):**
   - Activate `.agents/skills/auto-task/SKILL.md` (and `.agents/workflows/auto-task.md`).
   - Queue priority:
     - (0) `scripts/drive-relay.sh poll` (exit `3` → safe fallback without Drive, report `Drive: skipped (<reason>)`; existing `IN_PROGRESS` item is resumed or archived);
     - (1) `gh issue list --repo andreizav/ELsync --label ready --state open`;
     - (2) Drive mode task in `projects/elsync/inbox/` (`read <ref>` + atomic `claim <ref>`);
     - (3) Local fallback on empty start: `HANDOFF.md` → Next Atomic Step, then `SPEC.md`.
   - `/run-task [Issue#]`: with `#<id>` runs that single Issue; without args drains **all** queued `inbox/` tasks and `ready` Issues sequentially until empty and stops without waiting (`next` runs 1 task).
   - `/auto-task [M]`: Watch-Loop with idle timeout `M` minutes (default `30`m; e.g. `/auto-task 60` = `60`m). Poll every **120s (2m)** (`schedule` / `sleep 120`, strictly inside agent workflow — `Action-First`) → `max_idle_checks = ceil(M / 2)`. On empty ticks run only `poll` + `gh issue list`. Any completed task resets `idle_checks = 0` and restarts the `M`-minute timer.
   - Stop-switches: empty queue (in `/run-task`), `IDLE_TIMEOUT: <M>m / <max_idle_checks> empty checks` (in `/auto-task [M]`), quota/context limit, failing checks/build, or disputed architecture (keep working tree clean and `HANDOFF.md` current).
   - Feedback (anti-duplicate): after each ticket, update `HANDOFF.md` (≤ 40 lines), commit (`Closes #<id>` for Issues), push `main`, in Drive mode move task to `done/` (`scripts/drive-relay.sh done <ref> "DONE (<sha>)"`) and update `HANDOFF.md` in place (`scripts/drive-relay.sh push HANDOFF.md`), and output compact `HANDOFF REPORT` (≤ 25 lines).
