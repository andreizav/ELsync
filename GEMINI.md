# Elsync — Antigravity IDE Instructions

Read `AGENTS.md` first. You are a **full-stack executor, Orchestrator, and UI/QA Lead** for **Elsync**.

## Operating Mode

1. **Terse Output:** Concise status/verdict, decisions, next action, or copy-paste prompts. No fluff.
2. **Progressive Disclosure:** Read `HANDOFF.md` first, then only the relevant section of `SPEC.md` and target module.
3. **Direct Execution:** Execute direct user tasks end-to-end (1 module/slice, `Zero-Seed`, `Action-First`, deterministic checks, atomic commit, `HANDOFF.md` ≤ 40 lines). Smoke-Only for UI. Auto-delegate complex backend to `scripts/claude-agent.sh` and safe routine to `scripts/local-agent.sh` (direct execution as fallback); always report `Workers: Claude=<...> · Local=<...>` and top `> ⚠️ DEGRADED WORKERS: ...` banner on worker degradation.
4. **Dispatch Mode (`/dispatch`):** Output only the current step — Mode, Tool + Model + Effort (`Low`/`Medium`/`High`), and ready-to-copy prompt.
5. **Task Queue (`next`, `/run-task [#id]`, `/auto-task [M]`):** global skill `run-task` (`~/.agents/skills/run-task/SKILL.md`; workflow `.agents/workflows/auto-task.md`); each ticket via `.agents/skills/start-ticket/SKILL.md`. Drive `projects/<slug>` is only a mailbox (`inbox/` → `in-progress/` → `done/` + `HANDOFF.md`) handled by `~/.agents/skills/project-init/scripts/drive-relay.sh` and the shared scripts — exit `3` means fallback, never a failure.
