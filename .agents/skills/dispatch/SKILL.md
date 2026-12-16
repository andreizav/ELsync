---
name: dispatch
description: Plan and route a Elsync task using GitHub (andreizav/ELsync) as Source of Truth and Google Drive (projects/elsync inbox/in-progress/done) as optional lightweight task relay, outputting a terse current-step Routing Card.
---

# Dispatch (Elsync)

1. Read `HANDOFF.md` and check queue (`gh issue list --repo andreizav/ELsync --label ready --state open`; in Drive mode also `scripts/drive-relay.sh poll`, safe fallback on exit `3` → `Drive: skipped (<reason>)`).
2. Route according to `AGENTS.md` (auto-delegation: `scripts/claude-agent.sh` for complex backend, `scripts/local-agent.sh` for safe routine, direct execution as fallback).
3. Output **only** the current step:
   - **Режим:** Последовательно (or Параллельно only if non-overlapping).
   - **Куда и какой моделью:** `Antigravity` / `Claude Code` / `Local Model` + exact model + `Low`/`Medium`/`High`.
   - **Готовый промпт:** concise copy-paste prompt scoped to 1 module/slice.
