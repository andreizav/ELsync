---
description: Continuous task queue pipeline `/auto-task [M]` for Elsync (GitHub andreizav/ELsync + optional Google Drive projects/elsync inbox/in-progress/done relay with safe fallback, 120s Watch-Loop, M-minute idle timeout, worker banner).
---

# `/auto-task [M]` Workflow (Elsync)

1. Activate `.agents/skills/auto-task/SKILL.md`.
2. Parse optional positive integer `M` (idle timeout in minutes, default `30`); compute `max_idle_checks = ceil(M / 2)`; set `idle_checks = 0`.
3. Ensure clean `main` (`git status --porcelain` empty; `git fetch origin && git pull --ff-only origin main`).
4. Watch-Loop:
   - Run `scripts/drive-relay.sh poll` (`3` = safe fallback, skip Drive and report `Drive: skipped (<reason>)`) and `gh issue list --repo andreizav/ELsync --label ready --state open`.
   - Priority: Drive `in-progress/` → GitHub `ready` Issues → Drive `projects/elsync/inbox/` (`read <ref>` + atomic `claim <ref>`) → local fallback (`HANDOFF.md` / `SPEC.md` only on initial tick if explicitly requested).
   - If queue empty: increment `idle_checks`; if `idle_checks >= max_idle_checks` stop cleanly (`IDLE_TIMEOUT: <M>m / <max_idle_checks> empty checks`), else wait **120s** (`schedule` / `sleep 120`, lean tick — only `poll` + `gh issue list`) and re-check.
   - Execute 1 isolated slice (auto-delegating via `scripts/claude-agent.sh` / `scripts/local-agent.sh` with direct fallback), run checks (`pnpm gate`), update `HANDOFF.md` (≤ 40 lines), commit on branch (`Closes #<id>`), merge `--no-ff` into `main`, `git pull --rebase`, `git push origin main`.
   - In Drive mode: `scripts/drive-relay.sh done <ref> "DONE (<sha>)"` and `scripts/drive-relay.sh push HANDOFF.md` (in place, no duplicates).
   - Output compact `HANDOFF REPORT` (≤ 25 lines) with `Workers: Claude=<...> · Local=<...>` (and top `> ⚠️ DEGRADED WORKERS: ...` banner on worker degradation), reset `idle_checks = 0`.
