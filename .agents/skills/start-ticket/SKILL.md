---
name: start-ticket
description: Execute an assigned single-module Elsync ticket end-to-end (or pick the next READY task via `next` / `/run-task`) with verification, atomic commit, HANDOFF.md update, anti-duplicate Drive sync, and worker availability banner.
---

# Start Ticket (Elsync)

1. Read `AGENTS.md`, `HANDOFF.md`, and `.agents/project.conf`.
2. Run `scripts/drive-relay.sh poll` (`0` = Drive mode; `2` = manual `gws`; `3` = safe fallback without Drive → report `Drive: skipped (<reason>)`).
3. Select task: explicit Issue/ticket → Drive `in-progress/` → `gh issue list --repo andreizav/ELsync --label ready --state open` → Drive `projects/elsync/inbox/` (`18fsY3VNU47FpyCokQaI_sbM1PRiRlKZp`, `read <ref>` + atomic `claim <ref>`) → `HANDOFF.md` / `SPEC.md`.
4. Implement in 1 isolated module/slice (`Zero-Seed`, `Action-First`, Smoke-Only UI). Auto-delegate complex backend to `scripts/claude-agent.sh` and safe routine to `scripts/local-agent.sh` (direct execution as fallback).
5. Run project verification (`pnpm gate` or targeted checks).
6. Update `HANDOFF.md` (≤ 40 lines), commit on branch (`Closes #<id>` for Issues), merge `--no-ff` into `main`, `git pull --rebase`, `git push origin main`.
7. In Drive mode: move task to `done/` (`scripts/drive-relay.sh done <ref> "DONE (<sha>)"`) and update `HANDOFF.md` in place (`scripts/drive-relay.sh push HANDOFF.md`, never duplicate).
8. Output compact `HANDOFF REPORT` (≤ 25 lines) including `Workers: Claude=<OK|UNAVAILABLE|not-used> · Local=<OK|UNAVAILABLE|not-used>` (and top `> ⚠️ DEGRADED WORKERS: ...` banner if any worker is unavailable).
