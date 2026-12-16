# Portable `/project-init` Template (Servel Standard)

Reference guide for bootstrapping any new or existing project on macOS or Linux with the Servel Peer-to-Peer agent pipeline (**GitHub** as single Source of Truth + **Google Drive** `projects/<slug>` `inbox/` → `in-progress/` → `done/` + `HANDOFF.md` as lightweight relay + **Antigravity IDE**, **Claude Code**, and **Local Model**, no NotebookLM).

> **Zero-Seed Guarantee:** This template contains zero tokens, API keys, cookies, or `.env` values. Authentication always happens locally (`rclone config`, Antigravity `gdrive` plugin, `gws`, and `gh auth login`).

## 1. Prerequisites on a New Machine

1. **GitHub CLI (`gh`, Source of Truth):**
   ```bash
   gh auth status || gh auth login
   ```
2. **Google Drive CLI: one-time setup (optional, lightweight task/handoff relay only):**
   Root projects folder on Google Drive: `projects` (`1o3qpZhvlQ1kM-OipbDs5_0WB_w3aRkxH`). Project folder: `projects/<slug>` with subfolders `inbox/`, `in-progress/`, `done/` and `HANDOFF.md`.
   - **Automated backends (`drive-relay.sh status` exits `0`):**
     - `rclone` (recommended for headless/Linux/Mac):
       ```bash
       brew install rclone                           # Linux: sudo apt install rclone
       rclone config create gdrive drive scope=drive # opens browser for Google sign-in
       scripts/drive-relay.sh status                 # expect: DRIVE=ok backend=rclone
       ```
     - Built-in Antigravity `gdrive` plugin (automated in `scripts/drive-relay.sh`, `DRIVE=ok backend=gdrive`).
   - **Manual backend (`drive-relay.sh status` exits `2`):** `gws` (Google Workspace CLI). Confirm flags with `gws drive files <method> --help` and always list before creating to avoid duplicates.
   - **`scripts/drive-relay.sh` contract** (reads `.agents/project.conf`; env vars override):

     | Command | Effect |
     | :--- | :--- |
     | `status` | Detect backend (`rclone` / `gdrive` / `gws`) and auth. |
     | `ensure-folder` | Reuse or create `projects/<slug>` and `inbox/`, `in-progress/`, `done/`; print folder IDs; exit `4` on duplicates. |
     | `poll` | List active items in `in-progress/` and `inbox/`. |
     | `read <ref>` | Export/download task text from Drive (`inbox/` or `in-progress/`). |
     | `claim <ref>` | Atomically move a task from `inbox/` to `in-progress/`. |
     | `done <ref> [note]` | Move a completed task from `in-progress/` to `done/`. |
     | `push HANDOFF.md` | Update `HANDOFF.md` in place (uploads if absent; never duplicates). |

     Exit codes: `0` ready · `2` manual backend (`gws`) · `3` **safe fallback** · `4` duplicate folders · `64` usage.
   - **Safe Fallback (`exit 3`):** Never fail or stall. Take tasks from GitHub `ready` Issues → `HANDOFF.md` / `SPEC.md`, skip Drive sync, and report `Drive: skipped (<reason>)`.

## 2. Worker Scripts & Mandatory Availability Banner
- `scripts/claude-agent.sh` — delegates complex backend/architecture tasks to Claude Code (exit `2` = unavailable/quota/auth).
- `scripts/local-agent.sh` — delegates safe routine tasks to Local Model (`127.0.0.1:10100`).
- **Mandatory Banner:** Every `HANDOFF REPORT` includes `Workers: Claude=<OK|UNAVAILABLE|not-used> · Local=<OK|UNAVAILABLE|not-used>`. If either worker fails or is unavailable, place `> ⚠️ DEGRADED WORKERS: Claude=<...> · Local=<...>` at the very top of the response.

## 3. Template Placeholders (`.agents/project.conf`)

| Placeholder | Meaning | Elsync Value |
| :--- | :--- | :--- |
| `PROJECT_NAME` | Human-readable project name | `Elsync` |
| `PROJECT_SLUG` | Lowercase kebab-case slug | `elsync` |
| `GH_REPO` | GitHub repository (`<owner>/<repo>`) | `andreizav/ELsync` |
| `GDRIVE_FOLDER_NAME` | Drive folder path | `projects/elsync` |
| `GDRIVE_FOLDER_ID` | Project folder ID | `19J6vt2sZCIL_GQfV6akM8NPNWg4bqMMj` |
| `GDRIVE_ROOT_ID` | Parent `projects` folder ID | `1o3qpZhvlQ1kM-OipbDs5_0WB_w3aRkxH` |
| `GDRIVE_INBOX_ID` | `inbox/` folder ID | `18fsY3VNU47FpyCokQaI_sbM1PRiRlKZp` |
| `GDRIVE_IN_PROGRESS_ID` | `in-progress/` folder ID | `1On3st9abqnp-W5J33TdNd97Zo1I08GZc` |
| `GDRIVE_DONE_ID` | `done/` folder ID | `11LSBGyujXoSU6ETfPgDJOV1TXgyr5yIQ` |
