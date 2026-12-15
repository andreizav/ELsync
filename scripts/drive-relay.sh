#!/usr/bin/env bash
# drive-relay.sh — single entry point for the Google Drive lightweight relay
# (projects/<PROJECT_SLUG>: NEXT_TASK* + HANDOFF.md only; no NotebookLM).
#
# GitHub (main) stays the Source of Truth. Drive is optional: when no Drive CLI
# is installed or authorized, every command exits 3 so the agent falls back to
# GitHub `ready` Issues + HANDOFF.md / SPEC.md instead of failing.
#
# Usage: scripts/drive-relay.sh <command> [args]
#   status          detect backend + auth (rclone > gdrive > gws)
#   ensure-folder   create projects/<slug> only if absent (anti-duplicate)
#   ls              list the project folder
#   queue           print every NEXT_TASK* file (Google Docs exported as text)
#   push <file>     upload/update <file> in place, same name (e.g. HANDOFF.md)
#
# Exit codes:
#   0  ready, scripted backend (rclone)
#   2  manual backend (gdrive / gws authorized): use the command table in
#      docs/PROJECT_INIT_TEMPLATE.md §1; scripted ops are rclone-only
#   3  fallback: no CLI, not authorized, or Drive unreachable (never fatal)
#   4  duplicate project folders found: do not create, ask the user to dedupe
#   64 usage error
#
# Config: .agents/project.conf (KEY=VALUE, identifiers only). Environment
# variables with the same names override it. Zero-Seed: this script never
# prints or stores credentials; auth lives in the local CLI config only.
# Action-First: runs once per call, no background polling.

set -uo pipefail

readonly EXIT_OK=0 EXIT_MANUAL=2 EXIT_FALLBACK=3 EXIT_DUPLICATE=4 EXIT_USAGE=64
readonly RCLONE_FLAGS=(--contimeout 10s --timeout 20s --retries 1 --low-level-retries 1 --drive-export-formats txt)

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
conf_file="${PROJECT_CONF:-$repo_root/.agents/project.conf}"

# Read KEY=VALUE without sourcing (the file is data, not code).
conf_get() {
  local key="$1" value=""
  if [[ -f "$conf_file" ]]; then
    value="$(grep -E "^${key}=" "$conf_file" | tail -n 1 | cut -d= -f2- || true)"
    value="${value%\"}"; value="${value#\"}"
  fi
  printf '%s' "$value"
}

setting() {
  local key="$1" env_value="${!1-}"
  if [[ -n "$env_value" ]]; then printf '%s' "$env_value"; else conf_get "$key"; fi
}

PROJECT_SLUG="$(setting PROJECT_SLUG)"
[[ -n "$PROJECT_SLUG" ]] || PROJECT_SLUG="$(basename "$repo_root")"
GDRIVE_FOLDER_NAME="$(setting GDRIVE_FOLDER_NAME)"
[[ -n "$GDRIVE_FOLDER_NAME" ]] || GDRIVE_FOLDER_NAME="projects/$PROJECT_SLUG"
GDRIVE_RCLONE_REMOTE="$(setting GDRIVE_RCLONE_REMOTE)"

fallback() {
  echo "DRIVE=fallback reason=$1"
  echo "NEXT: use GitHub ready Issues + HANDOFF.md / SPEC.md; report 'Drive: skipped ($1)'."
  exit "$EXIT_FALLBACK"
}

has() { command -v "$1" >/dev/null 2>&1; }

run_with_timeout() {
  local secs="$1"; shift
  if has timeout; then timeout "$secs" "$@"
  elif has gtimeout; then gtimeout "$secs" "$@"
  else "$@"
  fi
}

# First rclone remote of type "drive" (or the configured one, if it exists).
rclone_remote() {
  local remotes
  remotes="$(rclone listremotes --long 2>/dev/null || true)"
  if [[ -n "$GDRIVE_RCLONE_REMOTE" ]]; then
    local name="${GDRIVE_RCLONE_REMOTE%:}:"
    grep -q "^${name}" <<<"$remotes" && printf '%s' "$name"
    return 0
  fi
  awk '$2 == "drive" { print $1; exit }' <<<"$remotes"
}

REMOTE=""
BACKEND=""

detect() {
  local rclone_reason=""
  if has rclone; then
    REMOTE="$(rclone_remote)"
    if [[ -n "$REMOTE" ]]; then
      if rclone lsf "$REMOTE" --max-depth 1 --dirs-only "${RCLONE_FLAGS[@]}" >/dev/null 2>&1; then
        BACKEND=rclone; return 0
      fi
      rclone_reason="rclone-remote-${REMOTE%:}-unauthorized-or-offline"
    else
      rclone_reason="rclone-no-drive-remote"
    fi
  fi
  if has gdrive && run_with_timeout 20 gdrive readonly ls --max 1 >/dev/null 2>&1; then
    BACKEND=gdrive; return 0
  fi
  if has gws && run_with_timeout 20 gws drive files list --params '{"pageSize":1}' >/dev/null 2>&1; then
    BACKEND=gws; return 0
  fi
  if [[ -n "$rclone_reason" ]]; then fallback "$rclone_reason"; fi
  if has gdrive || has gws; then fallback "drive-cli-unauthorized"; fi
  fallback "no-drive-cli"
}

require_scripted() {
  if [[ "$BACKEND" != rclone ]]; then
    echo "DRIVE=manual backend=$BACKEND folder=$GDRIVE_FOLDER_NAME"
    echo "NEXT: run the $BACKEND commands from docs/PROJECT_INIT_TEMPLATE.md §1 (ls before create)."
    exit "$EXIT_MANUAL"
  fi
}

folder_path() { printf '%s%s' "$REMOTE" "$GDRIVE_FOLDER_NAME"; }

# Count exact-name matches of the project folder inside its parent.
folder_matches() {
  local parent="${GDRIVE_FOLDER_NAME%/*}" name="${GDRIVE_FOLDER_NAME##*/}"
  [[ "$parent" == "$GDRIVE_FOLDER_NAME" ]] && parent=""
  rclone lsf "$REMOTE$parent" --dirs-only "${RCLONE_FLAGS[@]}" 2>/dev/null | grep -cxF "$name/" || true
}

cmd_status() {
  detect
  if [[ "$BACKEND" == rclone ]]; then
    echo "DRIVE=ok backend=rclone remote=${REMOTE%:} folder=$GDRIVE_FOLDER_NAME"
    exit "$EXIT_OK"
  fi
  require_scripted
}

cmd_ensure_folder() {
  detect; require_scripted
  local matches
  matches="$(folder_matches)"
  case "$matches" in
    0)
      rclone mkdir "$(folder_path)" "${RCLONE_FLAGS[@]}" || fallback "mkdir-failed"
      echo "DRIVE=ok folder=$GDRIVE_FOLDER_NAME action=created" ;;
    1)
      echo "DRIVE=ok folder=$GDRIVE_FOLDER_NAME action=reused" ;;
    *)
      echo "DRIVE=duplicate folder=$GDRIVE_FOLDER_NAME count=$matches"
      echo "NEXT: do not create; ask the user to merge them (rclone dedupe --dedupe-mode interactive)."
      exit "$EXIT_DUPLICATE" ;;
  esac
}

cmd_ls() {
  detect; require_scripted
  rclone lsf "$(folder_path)" "${RCLONE_FLAGS[@]}" || fallback "folder-missing-run-ensure-folder"
}

cmd_queue() {
  detect; require_scripted
  local files found=0 file
  files="$(rclone lsf "$(folder_path)" --files-only "${RCLONE_FLAGS[@]}" 2>/dev/null)" \
    || fallback "folder-missing-run-ensure-folder"
  while IFS= read -r file; do
    [[ "$file" == NEXT_TASK* ]] || continue
    found=1
    echo "===== $file"
    rclone cat "$(folder_path)/$file" "${RCLONE_FLAGS[@]}" || echo "(unreadable)"
  done <<<"$files"
  [[ "$found" == 1 ]] || echo "QUEUE=empty (no NEXT_TASK* in $GDRIVE_FOLDER_NAME)"
}

cmd_push() {
  local src="${1-}"
  [[ -n "$src" && -f "$src" ]] || { echo "usage: drive-relay.sh push <existing-file>" >&2; exit "$EXIT_USAGE"; }
  case "$(basename "$src")" in
    HANDOFF.md|NEXT_TASK*) ;;
    *) echo "refused: only HANDOFF.md and NEXT_TASK* belong in the relay" >&2; exit "$EXIT_USAGE" ;;
  esac
  detect; require_scripted
  [[ "$(folder_matches)" == 1 ]] || fallback "folder-missing-or-duplicate-run-ensure-folder"
  # copyto overwrites the same-named file in place instead of adding a duplicate.
  rclone copyto "$src" "$(folder_path)/$(basename "$src")" "${RCLONE_FLAGS[@]}" || fallback "upload-failed"
  echo "DRIVE=ok pushed=$(basename "$src") folder=$GDRIVE_FOLDER_NAME"
}

case "${1-}" in
  status) cmd_status ;;
  ensure-folder) cmd_ensure_folder ;;
  ls) cmd_ls ;;
  queue) cmd_queue ;;
  push) shift; cmd_push "$@" ;;
  *) sed -n '2,24p' "$0" >&2; exit "$EXIT_USAGE" ;;
esac
