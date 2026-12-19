---
name: dispatch
description: Manual prompt-only routing for Elsync (`/dispatch` or an explicit request for copy-paste prompts) — picks the current task and outputs a terse Launch Card (tool, model, effort, ready prompt); no execution.
---

# /dispatch — Launch Card (no execution)

1. **Task:** the one given; otherwise `python3 ~/.agents/skills/project-init/scripts/queue-next.py --root .` (read-only pick: GitHub `ready` → Drive `inbox/` → `HANDOFF.md`).
2. **Context:** `HANDOFF.md` + the relevant `SPEC.md` section only.
3. **Route:** tool + model + effort per the routing matrix in `AGENTS.md`; strong models for architecture, contracts and security, Local Model only for safe routine. Delegate complex backend to `scripts/claude-agent.sh`, safe routine to `scripts/local-agent.sh` (direct execution as fallback).
4. **Mode:** Sequential by default; Parallel only for independent areas without file overlap (say why). Current step only — never "after the report, open X".

## Output
- **Mode:** Sequential | Parallel (`<reason>`)
- **Where & model:** `<Antigravity | Claude Code | Local Model>` — **`<model>` (`<Low|Medium|High>`)**
- **Ready prompt:** target module/slice, goal, acceptance criteria, Zero-Seed / Action-First, tests; close with `HANDOFF.md`, commit, `finish`.
