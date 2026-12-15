---
name: auto-task
description: Queue bridge for `next`, `/run-task`, and `/auto-task [N]` in Elsync (GitHub andreizav/ELsync Source of Truth + optional Google Drive projects/elsync relay via scripts/drive-relay.sh with safe fallback), enforcing 1-slice isolation, Watch-Loop (120s / 15 idle timeout), remote STOP, and compact HANDOFF REPORT.
---

# `next`, `/run-task`, and `/auto-task [N]` (Elsync)

## 0. Project Binding & Drive Availability
- Binding: `.agents/project.conf` (`GH_REPO=andreizav/ELsync`, `GDRIVE_FOLDER_NAME=projects/elsync`, `GDRIVE_FOLDER_ID=19J6vt2sZCIL_GQfV6akM8NPNWg4bqMMj`).
- Run `scripts/drive-relay.sh status`: `0` rclone Drive mode · `2` manual `gdrive`/`gws` (`docs/PROJECT_INIT_TEMPLATE.md` §1) · `3` **safe fallback** (skip Drive, report `Drive: skipped (<reason>)`, never stall for login) · `4` duplicate folder (fallback + notify user).

## 1. Queue Priority
1. Drive mode: check `NEXT_TASK*` for remote `STOP` → stop immediately if present.
2. `gh issue list --repo andreizav/ELsync --label ready --state open`.
3. Drive mode: first `READY` task in `NEXT_TASK*`.
4. Fallback: `HANDOFF.md` → Next Atomic Step, then `SPEC.md`.

## 2. Execution & Watch-Loop (`/auto-task [N]`)
- Optional `N` runs strictly `N` tasks; omitted runs continuously.
- Empty queue before reaching `N`: increment `idle_checks`; stop at `15` (`IDLE_TIMEOUT: 30m / 15 empty checks`), otherwise wait **120s** (`schedule` / `sleep 120`) and re-check. Reset `idle_checks = 0` on every completed task.
- Per task: 1-slice implementation → project checks → `HANDOFF.md` (≤ 40 lines) → atomic commit (`Closes #<id>`) + `git push origin main` → Drive mode in-place sync (`HANDOFF.md` & `NEXT_TASK`) → compact `HANDOFF REPORT` (≤ 25 lines).
