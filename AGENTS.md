# Elsync — Shared Agent Constitution (`AGENTS.md`)

Universal contract shared by **Antigravity IDE (Gemini)**, **Claude Code**, and **Local Model**.

## 1. Hard Constraints
- **Code Quality First:** Never trade typing, validation, security, or tests for minor token savings.
- **Zero-Seed:** Zero real tokens, API keys, cookies, `.env` values, or demo secrets in code, templates, or Git.
- **Action-First:** No background polling loops, file watchers, or system autostart without explicit user consent.
- **Smoke-Only UI:** Visual UI checks are done manually by the user; do not use Browser Subagent for visual layout evaluation.
- **Single-Slice Isolation:** Touch at most one logical module/vertical slice per ticket.
- **40–60% Context Rule:** Keep working context lean; start a clean session after each completed ticket.

## 2. Peer-to-Peer Operating Model & Routing Matrix
**Antigravity IDE** and **Claude Code** operate as equal full-stack executors. Every dispatch specifies **Tool + Model + Effort (`Low` / `Medium` / `High`)**:

| Task Category | Target Tool | Recommended Model & Tier |
| :--- | :--- | :--- |
| Core architecture, security, complex multi-file bugs | **Claude Code** | **Claude Opus** (`High`) |
| Standard features, APIs, DB queries, refactors | **Claude Code** | **Claude Sonnet** (`Medium` / `High`) |
| Small targeted edits, config fixes, single-file tests | **Claude Code** | **Claude Sonnet** (`Low`) / **Haiku** (`Medium`) |
| Heavy architecture / security review | **Antigravity IDE** | **Gemini 4 Carbon** (`High`) |
| Module planning, diff review, complex UI | **Antigravity IDE** | **Gemini 4 Neon** (`Medium` / `High`) |
| Routine `/dispatch`, tests, UI polish, Smoke-Only QA | **Antigravity IDE** | **Gemini 4 Hydrogen** (`Low` / `Medium`) |

## 3. Source of Truth & Handoff Protocol
- **Single Source of Truth:** GitHub (`andreizav/ELsync`, `main`) holds all authoritative code, tests, `SPEC.md`, `HANDOFF.md` (≤ 40 lines), and rules/skills.
- **Google Drive Lightweight Relay:** `projects/elsync` (`19J6vt2sZCIL_GQfV6akM8NPNWg4bqMMj`, inside `projects` `1o3qpZhvlQ1kM-OipbDs5_0WB_w3aRkxH`) relays only `NEXT_TASK` and short `HANDOFF.md` updates (no NotebookLM, no secrets). Always check existing files before creating to prevent duplicates.
- **Drive Fallback:** Project binding lives in `.agents/project.conf`; Drive is accessed via `scripts/drive-relay.sh` (`status` / `ensure-folder` / `queue` / `push`). If the CLI is missing, unauthorized, or offline (exit `3`), never fail or stall — take tasks from GitHub `ready` Issues → `HANDOFF.md` / `SPEC.md` and report `Drive: skipped (<reason>)`.
