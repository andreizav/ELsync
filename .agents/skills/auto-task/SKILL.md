---
name: auto-task
description: Queue bridge for `next`, `/run-task [Issue#]`, and `/auto-task [M]` in Elsync (GitHub andreizav/ELsync Source of Truth + optional Google Drive projects/elsync inbox/in-progress/done relay via scripts/drive-relay.sh with safe fallback), enforcing 1-slice isolation, Watch-Loop (120s / M-min idle timeout), auto-delegation with worker banner, and compact HANDOFF REPORT.
---

# `next`, `/run-task [Issue#]`, and `/auto-task [M]` (Elsync)

## 0. Project Binding & Drive Availability
- Binding: `.agents/project.conf` (`GH_REPO=andreizav/ELsync`, `GDRIVE_FOLDER_NAME=projects/elsync`, `GDRIVE_FOLDER_ID=19J6vt2sZCIL_GQfV6akM8NPNWg4bqMMj`, `inbox=18fsY3VNU47FpyCokQaI_sbM1PRiRlKZp`, `in-progress=1On3st9abqnp-W5J33TdNd97Zo1I08GZc`, `done=11LSBGyujXoSU6ETfPgDJOV1TXgyr5yIQ`).
- Run `scripts/drive-relay.sh poll` (or `status`):
  - `0` — automated `rclone` or `gdrive` Drive mode;
  - `2` — manual `gws` (`docs/PROJECT_INIT_TEMPLATE.md` §1);
  - `3` — **safe fallback** (skip Drive, report `Drive: skipped (<reason>)`, never stall for login);
  - `4` — duplicate folder (fallback + notify user).

## 1. Queue Priority
1. Drive mode: existing `IN_PROGRESS` item in `projects/elsync/in-progress/` → resume or archive to `done/`.
2. `gh issue list --repo andreizav/ELsync --label ready --state open`.
3. Drive mode: task in `projects/elsync/inbox/` (`scripts/drive-relay.sh read <ref>` + atomic `scripts/drive-relay.sh claim <ref>`).
4. Local fallback on empty start: `HANDOFF.md` → Next Atomic Step, then `SPEC.md`.

## 2. Modes & Watch-Loop
- `next`: execute strictly 1 task and stop.
- `/run-task [Issue#]`: with `#<id>` execute that 1 Issue; without args drain **all** queued `inbox/` tasks and `ready` Issues sequentially until empty, then stop without waiting.
- `/auto-task [M]`: Watch-Loop with idle timeout `M` minutes (default `30`m; `max_idle_checks = ceil(M / 2)`). Poll every **120s (2m)** (`schedule` / `sleep 120`, strictly inside agent workflow — `Action-First`). On empty ticks run only `scripts/drive-relay.sh poll` + `gh issue list`. Completing any task resets `idle_checks = 0` and restarts the `M`-minute timer. Stop on `IDLE_TIMEOUT: <M>m / <max_idle_checks> empty checks`, quota/context limit, failing checks/build, or disputed architecture.

## 3. Execution, Auto-Delegation & Feedback
- Auto-delegation: `scripts/claude-agent.sh` for complex backend/architecture, `scripts/local-agent.sh` (`127.0.0.1:10100`) for safe routine, direct execution as fallback.
- **Worker Availability Banner (MANDATORY):** Always include `Workers: Claude=<OK|UNAVAILABLE|not-used> · Local=<OK|UNAVAILABLE|not-used>` in `HANDOFF REPORT`. If Claude (exit `2`) or Local Model is unavailable/fails, place `> ⚠️ DEGRADED WORKERS: Claude=<...> · Local=<...>` at the very top of the response.
- Per task: 1-slice implementation → project checks (`pnpm gate`) → `HANDOFF.md` (≤ 40 lines) → atomic commit (`Closes #<id>` for Issues) + merge/push `origin/main` → Drive mode `scripts/drive-relay.sh done <ref> "DONE (<sha>)"` + `scripts/drive-relay.sh push HANDOFF.md` (in place, no duplicates) → compact `HANDOFF REPORT` (≤ 25 lines).
