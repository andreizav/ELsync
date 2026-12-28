# Elsync — Shared Agent Constitution (`AGENTS.md`)

Universal contract shared by **Antigravity IDE (Gemini)**, **Claude Code**, and **Local Model**.

## 1. Hard Constraints

- **Code Quality First:** Never trade typing, validation, security, or tests for minor token savings.
- **Zero-Seed:** Zero real tokens, API keys, cookies, `.env` values, or demo secrets in code, templates, or Git.
- **Action-First:** No background polling loops, file watchers, or system autostart without explicit user consent.
- **Smoke-Only UI:** Visual UI checks are done manually by the user; do not use Browser Subagent for visual layout evaluation.
- **Single-Slice Isolation:** Touch at most one logical module/vertical slice per ticket.
- **40–60% Context Rule:** Keep working context lean; start a clean session after each completed ticket.
- **Worker Availability Banner (MANDATORY):** Always report worker status in `HANDOFF REPORT` (`Workers: Claude=<OK|UNAVAILABLE|not-used> · Local=<OK|UNAVAILABLE|not-used>`). If `scripts/claude-agent.sh` exits `2` or Local Model (`127.0.0.1:10100`, `scripts/local-agent.sh`) is unreachable/fails, put `> ⚠️ DEGRADED WORKERS: Claude=<...> · Local=<...>` at the very top of the response.

## 2. Peer-to-Peer Operating Model & Routing Matrix

**Antigravity IDE**, **Claude Code**, and **Local Model** collaborate via auto-delegation (`scripts/claude-agent.sh` for complex backend/architecture, `scripts/local-agent.sh` for safe routine/docs/tests, direct execution as fallback). Every dispatch specifies **Tool + Model + Effort (`Low` / `Medium` / `High`)**:

| Task Category                                            | Target Tool         | Recommended Model & Tier                               |
| :------------------------------------------------------- | :------------------ | :----------------------------------------------------- |
| Core architecture, security, complex multi-file bugs     | **Claude Code**     | **Claude Opus** (`High`)                               |
| Standard features, APIs, DB queries, refactors           | **Claude Code**     | **Claude Sonnet** (`Medium` / `High`)                  |
| Small targeted edits, config fixes, single-file tests    | **Claude Code**     | **Claude Sonnet** (`Low`) / **Haiku** (`Medium`)       |
| Heavy architecture / security review                     | **Antigravity IDE** | **Gemini 4 Carbon** (`High`)                           |
| Module planning, diff review, complex UI                 | **Antigravity IDE** | **Gemini 4 Neon** (`Medium` / `High`)                  |
| Routine `/dispatch`, tests, UI polish, Smoke-Only QA     | **Antigravity IDE** | **Gemini 4 Hydrogen** (`Low` / `Medium`)               |
| Safe routine formatting, docs, boilerplate, simple specs | **Local Model**     | `127.0.0.1:10100` via `scripts/local-agent.sh` (`Low`) |

## 3. Source of Truth & Handoff Protocol

- **Single Source of Truth:** GitHub (`andreizav/ELsync`, `main`) holds all authoritative code, tests, `SPEC.md`, `HANDOFF.md` (≤ 40 lines), and rules/skills.
- **Google Drive Lightweight Relay:** `projects/elsync` (`19J6vt2sZCIL_GQfV6akM8NPNWg4bqMMj`, inside `projects` `1o3qpZhvlQ1kM-OipbDs5_0WB_w3aRkxH`) relays tasks via `inbox/` (`18fsY3VNU47FpyCokQaI_sbM1PRiRlKZp`) → `in-progress/` (`1On3st9abqnp-W5J33TdNd97Zo1I08GZc`) → `done/` (`11LSBGyujXoSU6ETfPgDJOV1TXgyr5yIQ`) and updates `HANDOFF.md` in place (no NotebookLM, no secrets, anti-duplicate check before creation).
- **Drive Fallback:** Project binding lives in `.agents/project.conf`; Drive is accessed via `~/.agents/skills/project-init/scripts/drive-relay.sh` (`status` / `ensure-folder` / `poll` / `read` / `claim` / `done` / `push`). If the CLI is missing, unauthorized, or offline (exit `3`), never fail or stall — take tasks from GitHub `ready` Issues → `HANDOFF.md` / `SPEC.md` and report `Drive: skipped (<reason>)`.
