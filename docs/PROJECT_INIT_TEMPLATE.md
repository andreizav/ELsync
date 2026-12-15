# Portable `/project-init` Template (Servel Standard)

Reference guide for bootstrapping any new project on a MacBook or Linux host with the Servel Peer-to-Peer agent pipeline (**GitHub** as single Source of Truth + **Google Drive** `projects/<project>` as lightweight task/handoff relay + **Antigravity IDE** & **Claude Code**, no NotebookLM or extra tools).

> **Zero-Seed Guarantee:** This template contains zero tokens, API keys, cookies, or `.env` values. Authentication always happens locally (`rclone config` / `gdrive` / `gws` OAuth and `gh auth login`).

## 1. Prerequisites on a New Machine

1. **GitHub CLI (`gh`, Source of Truth):**
   ```bash
   gh auth status || gh auth login
   ```
2. **Google Drive CLI: one-time setup (optional, lightweight task/handoff relay only):**
   Root projects folder on Google Drive: `projects` (`1o3qpZhvlQ1kM-OipbDs5_0WB_w3aRkxH`, inside My Drive root). Project folder: `projects/<project>` (for Servel: `projects/servel`). It holds only `NEXT_TASK*` and `HANDOFF.md`.
   - **Recommended backend: `rclone`** (the only one `scripts/drive-relay.sh` drives end-to-end). Run once per machine, interactively; the OAuth token stays in `~/.config/rclone/rclone.conf` and never enters Git, logs or chat (`Zero-Seed`):
     ```bash
     brew install rclone                           # Linux: sudo apt install rclone
     rclone config create gdrive drive scope=drive # opens the browser for Google sign-in
     scripts/drive-relay.sh status                 # expect: DRIVE=ok backend=rclone
     ```
     `scope=drive` is required: narrower scopes cannot see the existing `projects` folder. On a headless host (`servel-nuc`) use `rclone authorize "drive"` on the MacBook and paste the result into `rclone config` there.
   - **Alternatives (manual mode, `drive-relay.sh` exits `2`):** `gdrive` plugin or `gws` (Google Workspace CLI). The agent runs these commands itself, always listing before creating (`gws` is not installed on the reference MacBook: confirm flags with `gws drive files <method> --help` before first use):

     | Operation | `gdrive` | `gws` |
     | :--- | :--- | :--- |
     | Auth check | `gdrive readonly ls --max 1` | `gws drive files list --params '{"pageSize":1}'` |
     | List folder | `gdrive readonly ls <GDRIVE_FOLDER_ID> --max 20` | `gws drive files list --params '{"q":"'<GDRIVE_FOLDER_ID>' in parents and trashed=false"}'` |
     | Read `NEXT_TASK` | `gdrive readonly export <FILE_ID> <tmp.md> --format md` (`download` for `.md`) | `gws drive files export --params '{"fileId":"<FILE_ID>","mimeType":"text/plain"}'` |
     | Create folder (only if absent) | `gdrive mutate mkdir "<PROJECT_SLUG>" --parent <GDRIVE_ROOT_ID>` | `gws drive files create --json '{"name":"<PROJECT_SLUG>","mimeType":"application/vnd.google-apps.folder","parents":["<GDRIVE_ROOT_ID>"]}'` |
     | Update `HANDOFF.md` in place | `gdrive mutate update <FILE_ID> HANDOFF.md` | `gws drive files update --params '{"fileId":"<FILE_ID>"}' --upload HANDOFF.md` |
   - **`scripts/drive-relay.sh` contract** (project binding comes from `.agents/project.conf`; env vars with the same names override it):

     | Command | Effect |
     | :--- | :--- |
     | `status` | Detect backend (`rclone` > `gdrive` > `gws`) and auth. |
     | `ensure-folder` | Create `projects/<slug>` only if absent; reuse if present; exit `4` on duplicates (never creates a second one). |
     | `ls` / `queue` | List the folder / print every `NEXT_TASK*` (Google Docs exported as text) for `STOP` and `READY`. |
     | `push HANDOFF.md` | Update the same-named file in place (only `HANDOFF.md` and `NEXT_TASK*` are accepted). |

     Exit codes: `0` ready · `2` manual backend (use the table above) · `3` **fallback** · `4` duplicate folders · `64` usage.
   - **Fallback (no CLI, not authorized, offline → exit `3`):** never fail, never stop a loop to ask for a login. Take the queue from GitHub `ready` Issues, then `HANDOFF.md` / `SPEC.md`; skip Drive sync and report `Drive: skipped (<reason>)` in the `HANDOFF REPORT`. GitHub `main` stays the Source of Truth, so nothing is lost; the next machine with Drive access syncs `HANDOFF.md`.
3. **Install global skill:**
   Copy the skill definition into `~/.agents/skills/project-init/SKILL.md` (symlinked to `~/.gemini/config/skills/project-init/SKILL.md` on macOS). The canonical `drive-relay.sh` lives next to it in `~/.agents/skills/project-init/scripts/` and is copied into each project's `scripts/`.

## 2. Template Placeholders

When `/project-init` runs in a new directory, it resolves and substitutes:

| Placeholder | Meaning | Example |
| :--- | :--- | :--- |
| `<PROJECT_NAME>` | Human-readable project name | `MyApp` |
| `<PROJECT_SLUG>` | Lowercase kebab-case repo slug | `my-app` |
| `<GH_REPO>` | Private GitHub repo (`<owner>/<slug>`) | `andreizav/my-app` |
| `<GDRIVE_FOLDER_NAME>` | Exact project folder inside `projects/` on Google Drive | `projects/my-app` (e.g. `projects/servel`) |
| `<GDRIVE_FOLDER_ID>` | Google Drive folder ID (reused if already present; optional for `rclone`, which works by path) | `<folder-id>` |

All placeholders are written once into `.agents/project.conf` (`PROJECT_NAME`, `PROJECT_SLUG`, `GH_REPO`, `GDRIVE_FOLDER_NAME`, `GDRIVE_FOLDER_ID`, `GDRIVE_ROOT_ID`, optional `GDRIVE_RCLONE_REMOTE`), the single project binding read by `scripts/drive-relay.sh`, `next`, `/run-task`, `/auto-task [N]` and `/dispatch`. Identifiers only, never credentials.

## 3. Scaffolded Project Layout

Running `/project-init` creates:

```text
<project-root>/
├── AGENTS.md                           # Shared constitution (Zero-Seed, Action-First, Routing Matrix)
├── GEMINI.md                           # Antigravity IDE rules + next / /run-task / /auto-task bridge
├── CLAUDE.md                           # Claude Code execution protocol + HANDOFF.md contract
├── SPEC.md                             # Empty starter specification & backlog
├── HANDOFF.md                          # Compact session state (<= 40 lines)
├── .gitignore                          # Zero-Seed exclusions (.env*, *.pem, *.key, *cookies*)
├── scripts/
│   └── drive-relay.sh                  # Drive relay entry point (status / ensure-folder / queue / push)
├── .agents/
│   ├── project.conf                    # Project binding: slug, GH repo, Drive folder (no secrets)
│   ├── skills/
│   │   ├── start-ticket/SKILL.md       # Single-ticket execution via next / /run-task
│   │   ├── dispatch/SKILL.md           # Current-step Launch Card routing
│   │   └── auto-task/SKILL.md          # Queue bridge (GitHub ready -> Google Drive NEXT_TASK)
│   └── workflows/
│       └── auto-task.md                # Continuous /auto-task loop with stop-switches
├── .github/
│   └── workflows/
│       └── sync-context.yml            # Auto-updates PROJECT_CONTEXT.md & TASKS_HISTORY.md [skip ci]
└── docs/
    ├── PROJECT_CONTEXT.md              # Living file tree, recent commits, active HANDOFF.md
    └── TASKS_HISTORY.md                # Append-only commit history
```

## 4. Queue, Watch-Loop & Feedback Contract

1. **Task discovery order (`next`, `/run-task`, `/auto-task [N]`):**
   - `scripts/drive-relay.sh status` once per run (and per Watch-Loop tick). Exit `3` → Drive fallback: skip every Drive step below.
   - If Drive is available: `scripts/drive-relay.sh queue` and check the title/opening lines of `NEXT_TASK*` in `<GDRIVE_FOLDER_NAME>` for remote directive `STOP` (stops immediately if present).
   - `gh issue list --repo <GH_REPO> --label ready --state open`
   - If empty and Drive is available: first `READY` item in `NEXT_TASK*` (NotebookLM is not used)
   - Local fallback: `HANDOFF.md` → Next Atomic Step, then `SPEC.md` backlog
2. **Counter `N` & Watch-Loop (`/auto-task [N]`):**
   - `/auto-task N` (positive integer `N`): execute strictly `N` `READY` tasks and exit cleanly after the `N`-th task.
   - `/auto-task` (no `N`): run continuously until a stop-switch triggers or model quota is exhausted.
   - **Watch-Loop (empty queue standby):** if no `READY` tasks exist and `completed < N` (or `N` is unset), increment `idle_checks` (starts at `0`, resets to `0` after every completed task). At `15` consecutive empty checks (`IDLE_TIMEOUT: 30m / 15 empty checks`), stop cleanly with final `HANDOFF REPORT`; otherwise pause **120 seconds (2 min)** (`schedule` timer in Antigravity IDE / `sleep 120` in CLI) and re-check Google Drive `NEXT_TASK` (including `STOP`) and GitHub `ready` Issues. Strictly inside the agent workflow, never inside app code (`Action-First`).
   - **Stop-switches:** `completed == N`, `IDLE_TIMEOUT: 30m / 15 empty checks`, directive `STOP` in `NEXT_TASK`, model quota exhaustion, unresolvable build/test failure, or disputed architectural decision (always leave clean working tree and current `HANDOFF.md`).
3. **Completion feedback (Anti-Duplicate Google Drive Sync):**
   - Run deterministic checks (`typecheck`, `test`, `build`).
   - Update `HANDOFF.md` (`<= 40` lines), commit (`Closes #<id>` for GitHub Issues), and `git push origin main`.
   - If Drive is available: mark `NEXT_TASK` status `DONE` and `scripts/drive-relay.sh push HANDOFF.md` (in place, no duplicates; manual backend: list first, then `update`). On fallback: skip and report `Drive: skipped (<reason>)` (`Zero-Seed` — no secrets/keys/`.env`, no NotebookLM).
   - Output compact `HANDOFF REPORT` (`<= 25` lines).

## 5. Optional macOS Fast-Forward Auto-Sync (Action-First)

Installed **only** on explicit user confirmation during `/project-init`, adapted from Servel's `scripts/mac-auto-sync.sh` and `scripts/install-mac-sync.sh`:
- LaunchAgent label: `com.<PROJECT_SLUG>.git-autosync` (30s interval, `--uninstall` supported).
- Lock directory: `/tmp/<PROJECT_SLUG>-mac-autosync.lock`, log: `/tmp/<PROJECT_SLUG>-mac-autosync.log`.
- **4 mandatory safety guards:** branch is `main`, clean working tree, no in-progress merge/rebase/cherry-pick, strict fast-forward (`git merge --ff-only origin/main`).
