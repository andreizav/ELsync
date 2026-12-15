---
description: Continuous task queue pipeline `/auto-task [N]` for Elsync (GitHub andreizav/ELsync + optional Google Drive projects/elsync relay with safe fallback, 120s Watch-Loop, 30m/15 idle timeout, remote STOP).
---

# `/auto-task [N]` Workflow (Elsync)

1. Activate `.agents/skills/auto-task/SKILL.md`.
2. Parse optional positive integer `N`; set `completed = 0`, `idle_checks = 0`.
3. Ensure clean `main` (`git status --porcelain` empty; `git fetch origin && git pull --ff-only origin main`).
4. Loop while `N` is unset or `completed < N`:
   - Run `scripts/drive-relay.sh status` (`3` = safe fallback, skip Drive).
   - Check remote `STOP` (Drive mode), then `gh issue list --repo andreizav/ELsync --label ready --state open`, then Drive `NEXT_TASK*`, then `HANDOFF.md` / `SPEC.md`.
   - If queue empty: increment `idle_checks`; if `>= 15` stop (`IDLE_TIMEOUT: 30m / 15 empty checks`), else wait 120s and re-check.
   - Execute 1 slice, run checks, update `HANDOFF.md` (≤ 40 lines), commit (`Closes #<id>`), `git pull --rebase`, `git push origin main`, sync Drive in place (if active), output `HANDOFF REPORT` (≤ 25 lines), increment `completed`, reset `idle_checks = 0`.
