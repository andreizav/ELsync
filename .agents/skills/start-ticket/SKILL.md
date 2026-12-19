---
name: start-ticket
description: Elsync per-ticket pipeline — one module/slice, implement, verify, HANDOFF.md, commit, finish (push + Drive sync). Called by the global `run-task` queue skill for every task, or directly for an assigned ticket.
---

# /start-ticket — One Elsync Ticket End-to-End

Task selection and queue modes (`next`, `/run-task [#id]`, `/auto-task [M]`) live in the global skill `run-task`; this skill is one ticket.

1. **Context:** `AGENTS.md`, `HANDOFF.md`, the relevant `SPEC.md` section, the target module only.
2. **Scope:** one module/slice; `Zero-Seed`, `Action-First`; UI is Smoke-Only (visual QA by Andrey). Delegate complex backend to `scripts/claude-agent.sh`, safe routine to `scripts/local-agent.sh` (direct execution as fallback).
3. **Verify:** `pnpm gate` (`scripts/gate.sh`) or targeted `pnpm --filter <pkg> test` — never commit red.
4. **Commit:** rewrite `HANDOFF.md` (≤ 40 lines); conventional commit (`Closes #<n>` for Issues). Work on a branch; merge `--no-ff` into `main` before finishing.
5. **Finish:** `node ~/.agents/skills/project-init/scripts/finish.mjs --root . [--drive-ref <ref>]` — rebase + push, Drive `done` + `push HANDOFF.md`, Workers line.
6. **Report:** `HANDOFF REPORT` (≤ 25 lines) per global `AGENTS.md`: what changed, checks, who did what, the `finish` block, 1–3 sentences of direction.
