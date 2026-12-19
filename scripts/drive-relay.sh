#!/usr/bin/env bash
# drive-relay.sh — single entry point for the Google Drive lightweight relay
# (projects/<PROJECT_SLUG>: HANDOFF.md + inbox/ -> in-progress/ -> done/, no NotebookLM).
#
# GitHub (main) stays the Source of Truth. Drive is optional: when no Drive CLI
# is installed or authorized, every command exits 3 so the agent falls back to
# GitHub `ready` Issues + HANDOFF.md / SPEC.md instead of failing.
#
# Usage: scripts/drive-relay.sh <command> [args]
#   status              detect backend + auth (rclone > gdrive > gws)
#   ensure-folder       create projects/<slug> + inbox/in-progress/done only if absent
#   ls                  list root, inbox/, and in-progress/
#   poll                lightweight 1-line check (TAB-separated): IN_PROGRESS | TASK | EMPTY
#   read <ref>          print task contents (Google Doc exported to md/txt)
#   queue               print the top pending task in in-progress/ or inbox/
#   claim <ref>         atomically move task into in-progress/
#   done <ref> [note]   move task into done/ (+ optional comment on gdrive)
#   push <file>         update HANDOFF.md in place (anti-duplicate)
#
# Exit codes:
#   0  ready, scripted backend (rclone or gdrive)
#   2  manual backend (gws authorized): use ~/Development/projects/servel/docs/PROJECT_INIT_TEMPLATE.md §1
#   3  fallback: no CLI, not authorized, or Drive unreachable (never fatal)
#   4  duplicate project folders/files found: do not create, ask user to dedupe
#   64 usage error
#
# Config: .agents/project.conf (KEY=VALUE, identifiers only). Environment
# variables with the same names override it. Zero-Seed: never prints or stores
# credentials; auth lives in the local CLI config / IDE plugin only.
# Action-First: runs once per call, no background polling.

set -uo pipefail

readonly EXIT_OK=0 EXIT_MANUAL=2 EXIT_FALLBACK=3 EXIT_DUPLICATE=4 EXIT_USAGE=64
readonly RCLONE_FLAGS=(--contimeout 10s --timeout 20s --retries 2 --low-level-retries 2 --drive-export-formats txt)
readonly FOLDER_MIME="application/vnd.google-apps.folder"
readonly GDOC_MIME="application/vnd.google-apps.document"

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
GDRIVE_FOLDER_ID="$(setting GDRIVE_FOLDER_ID)"
GDRIVE_ROOT_ID="$(setting GDRIVE_ROOT_ID)"
GDRIVE_INBOX_ID="$(setting GDRIVE_INBOX_ID)"
GDRIVE_IN_PROGRESS_ID="$(setting GDRIVE_IN_PROGRESS_ID)"
GDRIVE_DONE_ID="$(setting GDRIVE_DONE_ID)"
GDRIVE_RCLONE_REMOTE="$(setting GDRIVE_RCLONE_REMOTE)"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/drive-relay.XXXXXX")"
cleanup() {
  [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]] && rm -rf "$TMP_DIR"
}
trap cleanup EXIT

make_tmp() {
  mktemp "$TMP_DIR/tmp.XXXXXX"
}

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

# Retry wrapper for gdrive CLI (handles transient shared-project 403 rateLimitExceeded).
# Backoff delays: 2s, 5s, 10s, 20s (~37s total window) to survive 1-minute quota spikes.
GDRIVE_LAST_ERR=""
gdrive_call() {
  local delays=(2 5 10 20)
  local attempt=0 max_attempts=5 err_file out_file rc=0
  err_file="$(make_tmp)"
  out_file="$(make_tmp)"
  while [[ $attempt -lt $max_attempts ]]; do
    if run_with_timeout 25 gdrive "$@" >"$out_file" 2>"$err_file"; then
      cat "$out_file"
      GDRIVE_LAST_ERR=""
      return 0
    else
      rc=$?
    fi
    GDRIVE_LAST_ERR="$(cat "$err_file" 2>/dev/null || true)"
    if grep -Eqi "rateLimitExceeded|RATE_LIMIT_EXCEEDED|Quota exceeded|429|503|timeout|EOF|connection reset" <<<"$GDRIVE_LAST_ERR"; then
      if [[ $attempt -lt ${#delays[@]} ]]; then
        sleep "${delays[$attempt]}"
        attempt=$((attempt + 1))
        continue
      fi
    fi
    return "$rc"
  done
  return "$rc"
}

gdrive_error_reason() {
  if grep -Eqi "rateLimitExceeded|RATE_LIMIT_EXCEEDED|Quota exceeded" <<<"$GDRIVE_LAST_ERR"; then
    printf '%s' "gdrive-rate-limited"
  else
    printf '%s' "gdrive-unauthorized-or-offline"
  fi
}

# Parse gdrive --json array into TAB-separated rows: id \t mimeType \t modifiedTime \t name
json_to_tsv() {
  if has jq; then
    jq -r '(. // []) | sort_by(.modifiedTime // "", .name // "") | .[] | [(.id // ""), (.mimeType // ""), (.modifiedTime // ""), (.name // "")] | @tsv' 2>/dev/null || true
  elif has python3; then
    python3 -c '
import json, sys
try:
    data = json.load(sys.stdin) or []
except Exception:
    sys.exit(0)
data.sort(key=lambda x: (x.get("modifiedTime") or "", x.get("name") or ""))
for item in data:
    row = [item.get("id") or "", item.get("mimeType") or "", item.get("modifiedTime") or "", (item.get("name") or "").replace("\t", " ").replace("\n", " ")]
    print("\t".join(row))
' 2>/dev/null || true
  else
    fallback "missing-jq-and-python3"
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
VAULT_RCLONE_CONF=""
GDRIVE_ROOT_CACHE=""
GDRIVE_ROOT_LOADED=0
GDRIVE_INPROG_CACHE=""
GDRIVE_INPROG_LOADED=0

cleanup_vault_rclone_conf() {
  if [[ -n "${VAULT_RCLONE_CONF:-}" ]]; then
    rm -f "$VAULT_RCLONE_CONF" 2>/dev/null || true
  fi
}

# Load rclone config from Servel Secrets Vault into an ephemeral file when no local config exists.
load_rclone_from_vault() {
  [[ -n "${RCLONE_CONFIG:-}" ]] && return 1
  local helper="" candidate
  # Project copy first, then the shared one (~/.agents/.../scripts) so every project reaches the Vault.
  for candidate in \
    "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/servel-secret.sh" \
    "${SERVEL_SECRET_CLI:-}" \
    "$HOME/.agents/skills/project-init/scripts/servel-secret.sh"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then helper="$candidate"; break; fi
  done
  [[ -n "$helper" ]] || return 1
  local tmp_base="${TMPDIR:-/tmp}"
  [[ -d /dev/shm && -w /dev/shm ]] && tmp_base="/dev/shm"
  local tmp_conf
  tmp_conf="$(umask 077 && mktemp "${tmp_base%/}/servel-relay-rclone.XXXXXX")" || return 1
  if "$helper" get "${SERVEL_RCLONE_SECRET:-rclone/gdrive}" > "$tmp_conf" 2>/dev/null && [[ -s "$tmp_conf" ]]; then
    chmod 600 "$tmp_conf"
    VAULT_RCLONE_CONF="$tmp_conf"
    export RCLONE_CONFIG="$tmp_conf"
    trap cleanup_vault_rclone_conf EXIT INT TERM
    return 0
  fi
  rm -f "$tmp_conf" 2>/dev/null || true
  return 1
}

# Optional probe mode: "poll" probes in-progress/ directly when folder IDs are cached
# to avoid a redundant root listing API call on every Watch-Loop tick.
detect() {
  [[ -n "$BACKEND" ]] && return 0
  local mode="${1-default}" rclone_reason="" gdrive_reason=""
  if has rclone; then
    REMOTE="$(rclone_remote)"
    if [[ -z "$REMOTE" ]] && load_rclone_from_vault; then
      REMOTE="$(rclone_remote)"
    fi
    if [[ -n "$REMOTE" ]]; then
      if rclone lsf "$REMOTE" --max-depth 1 --dirs-only "${RCLONE_FLAGS[@]}" >/dev/null 2>&1; then
        BACKEND=rclone; return 0
      fi
      rclone_reason="rclone-remote-${REMOTE%:}-unauthorized-or-offline"
    else
      rclone_reason="rclone-no-drive-remote"
    fi
  fi
  if has gdrive; then
    local raw
    if [[ "$mode" == "poll" && -n "$GDRIVE_IN_PROGRESS_ID" && -n "$GDRIVE_INBOX_ID" ]]; then
      if raw="$(gdrive_call readonly ls "$GDRIVE_IN_PROGRESS_ID" --max 100 --json)"; then
        GDRIVE_INPROG_CACHE="$(printf '%s' "$raw" | json_to_tsv)"
        GDRIVE_INPROG_LOADED=1
        BACKEND=gdrive; return 0
      fi
    elif [[ "$mode" == "direct" ]]; then
      # Caller will perform the real gdrive call immediately (saves 1 probe API call).
      BACKEND=gdrive; return 0
    elif [[ -n "$GDRIVE_FOLDER_ID" ]]; then
      if raw="$(gdrive_call readonly ls "$GDRIVE_FOLDER_ID" --max 100 --json)"; then
        GDRIVE_ROOT_CACHE="$(printf '%s' "$raw" | json_to_tsv)"
        GDRIVE_ROOT_LOADED=1
        BACKEND=gdrive; return 0
      fi
    elif gdrive_call readonly ls --max 1 >/dev/null; then
      BACKEND=gdrive; return 0
    fi
    gdrive_reason="$(gdrive_error_reason)"
  fi
  if has gws && run_with_timeout 20 gws drive files list --params '{"pageSize":1}' >/dev/null 2>&1; then
    BACKEND=gws; return 0
  fi
  if [[ -n "$gdrive_reason" ]]; then fallback "$gdrive_reason"; fi
  if [[ -n "$rclone_reason" ]]; then fallback "$rclone_reason"; fi
  if has gws; then fallback "gws-unauthorized"; fi
  fallback "no-drive-cli"
}

require_scripted() {
  if [[ "$BACKEND" != rclone && "$BACKEND" != gdrive ]]; then
    echo "DRIVE=manual backend=$BACKEND folder=$GDRIVE_FOLDER_NAME"
    echo "NEXT: run the $BACKEND commands from ~/Development/projects/servel/docs/PROJECT_INIT_TEMPLATE.md §1 (ls before create)."
    exit "$EXIT_MANUAL"
  fi
}

# ---- rclone helpers ----
rclone_folder_path() { printf '%s%s' "$REMOTE" "$GDRIVE_FOLDER_NAME"; }

rclone_folder_matches() {
  local parent="${GDRIVE_FOLDER_NAME%/*}" name="${GDRIVE_FOLDER_NAME##*/}"
  [[ "$parent" == "$GDRIVE_FOLDER_NAME" ]] && parent=""
  rclone lsf "$REMOTE$parent" --dirs-only "${RCLONE_FLAGS[@]}" 2>/dev/null | grep -cxF "$name/" || true
}

rclone_ensure_subdir() {
  local sub="$1" base matches
  base="$(rclone_folder_path)"
  matches="$(rclone lsf "$base" --dirs-only "${RCLONE_FLAGS[@]}" 2>/dev/null | grep -cxF "$sub/" || true)"
  case "$matches" in
    0) rclone mkdir "$base/$sub" "${RCLONE_FLAGS[@]}" || fallback "mkdir-$sub-failed" ;;
    1) ;;
    *)
      echo "DRIVE=duplicate folder=$GDRIVE_FOLDER_NAME/$sub count=$matches"
      exit "$EXIT_DUPLICATE" ;;
  esac
}

rclone_file_exists() {
  local full_path="$1" dir fname
  dir="${full_path%/*}"
  fname="${full_path##*/}"
  rclone lsf "$dir" --files-only "${RCLONE_FLAGS[@]}" 2>/dev/null | grep -qxF "$fname"
}

# ---- gdrive helpers ----
gdrive_ls_tsv() {
  local fid="$1" raw
  raw="$(gdrive_call readonly ls "$fid" --max 100 --json)" || return 1
  printf '%s' "$raw" | json_to_tsv
}

gdrive_resolve_project_folder() {
  if [[ -n "$GDRIVE_FOLDER_ID" ]]; then
    return 0
  fi
  # Default to the shared projects/ root if not yet recorded in .agents/project.conf.
  if [[ -z "$GDRIVE_ROOT_ID" ]]; then
    local top_rows tid tmime tmtime tname
    top_rows="$(gdrive_call readonly ls --max 100 --json | json_to_tsv)" || fallback "gdrive-ls-my-drive-failed"
    while IFS=$'\t' read -r tid tmime tmtime tname; do
      if [[ "$tmime" == "$FOLDER_MIME" && "$(printf '%s' "$tname" | tr '[:upper:]' '[:lower:]')" == "projects" ]]; then
        GDRIVE_ROOT_ID="$tid"
        break
      fi
    done <<<"$top_rows"
  fi
  [[ -n "$GDRIVE_ROOT_ID" ]] || fallback "missing-GDRIVE_FOLDER_ID-and-GDRIVE_ROOT_ID"
  local rows exact_matches=0 exact_id="" ci_matches=0 ci_id="" id mime mtime name
  local slug="${GDRIVE_FOLDER_NAME##*/}" slug_lc name_lc
  slug_lc="$(printf '%s' "$slug" | tr '[:upper:]' '[:lower:]')"
  rows="$(gdrive_ls_tsv "$GDRIVE_ROOT_ID")" || fallback "gdrive-ls-root-failed"
  while IFS=$'\t' read -r id mime mtime name; do
    [[ "$mime" == "$FOLDER_MIME" ]] || continue
    if [[ "$name" == "$slug" ]]; then
      exact_matches=$((exact_matches + 1))
      exact_id="$id"
    fi
    name_lc="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
    if [[ "$name_lc" == "$slug_lc" ]]; then
      ci_matches=$((ci_matches + 1))
      ci_id="$id"
    fi
  done <<<"$rows"
  if [[ "$exact_matches" -gt 1 ]]; then
    echo "DRIVE=duplicate folder=$GDRIVE_FOLDER_NAME count=$exact_matches"
    echo "NEXT: do not create; ask the user to merge duplicate folders in Drive."
    exit "$EXIT_DUPLICATE"
  fi
  if [[ "$exact_matches" -eq 1 ]]; then
    GDRIVE_FOLDER_ID="$exact_id"
    return 0
  fi
  # Case-insensitive reuse (e.g. phone created "MyApp", local dir is "my-app" or "myapp").
  case "$ci_matches" in
    0) return 1 ;;
    1) GDRIVE_FOLDER_ID="$ci_id"; return 0 ;;
    *)
      echo "DRIVE=duplicate folder=$GDRIVE_FOLDER_NAME count=$ci_matches"
      echo "NEXT: do not create; ask the user to merge duplicate folders in Drive."
      exit "$EXIT_DUPLICATE" ;;
  esac
}

gdrive_load_root_cache() {
  if [[ "$GDRIVE_ROOT_LOADED" -eq 0 ]]; then
    gdrive_resolve_project_folder || fallback "folder-missing-run-ensure-folder"
    GDRIVE_ROOT_CACHE="$(gdrive_ls_tsv "$GDRIVE_FOLDER_ID")" || fallback "$(gdrive_error_reason)"
    GDRIVE_ROOT_LOADED=1
  fi
}

gdrive_find_subdir_id() {
  local target="$1" id mime mtime name matches=0 found=""
  gdrive_load_root_cache
  while IFS=$'\t' read -r id mime mtime name; do
    [[ "$mime" == "$FOLDER_MIME" && "$name" == "$target" ]] || continue
    matches=$((matches + 1))
    found="$id"
  done <<<"$GDRIVE_ROOT_CACHE"
  if [[ "$matches" -gt 1 ]]; then
    echo "DRIVE=duplicate folder=$GDRIVE_FOLDER_NAME/$target count=$matches"
    exit "$EXIT_DUPLICATE"
  fi
  printf '%s' "$found"
}

gdrive_ensure_subdir() {
  local target="$1" var_name="$2" existing created new_id
  existing="${!var_name-}"
  if [[ -z "$existing" ]]; then
    existing="$(gdrive_find_subdir_id "$target")"
  fi
  if [[ -n "$existing" ]]; then
    printf -v "$var_name" '%s' "$existing"
    return 0
  fi
  created="$(gdrive_call mutate mkdir "$target" --parent "$GDRIVE_FOLDER_ID")" || fallback "mkdir-$target-failed"
  new_id="$(sed -nE 's/.*\(ID: ([^)]+)\).*/\1/p' <<<"$created" | head -n 1)"
  [[ -n "$new_id" ]] || {
    GDRIVE_ROOT_CACHE=""
    GDRIVE_ROOT_LOADED=0
    new_id="$(gdrive_find_subdir_id "$target")"
  }
  [[ -n "$new_id" ]] || fallback "mkdir-$target-id-unparsed"
  printf -v "$var_name" '%s' "$new_id"
}

gdrive_resolve_subfolders() {
  if [[ -z "$GDRIVE_INBOX_ID" ]]; then GDRIVE_INBOX_ID="$(gdrive_find_subdir_id inbox)"; fi
  if [[ -z "$GDRIVE_IN_PROGRESS_ID" ]]; then GDRIVE_IN_PROGRESS_ID="$(gdrive_find_subdir_id in-progress)"; fi
  if [[ -z "$GDRIVE_DONE_ID" ]]; then GDRIVE_DONE_ID="$(gdrive_find_subdir_id done)"; fi
}

# ---- commands ----

cmd_status() {
  detect
  if [[ "$BACKEND" == rclone ]]; then
    echo "DRIVE=ok backend=rclone remote=${REMOTE%:} folder=$GDRIVE_FOLDER_NAME"
    exit "$EXIT_OK"
  fi
  if [[ "$BACKEND" == gdrive ]]; then
    echo "DRIVE=ok backend=gdrive folder=$GDRIVE_FOLDER_NAME id=${GDRIVE_FOLDER_ID:-auto}"
    exit "$EXIT_OK"
  fi
  require_scripted
}

cmd_ensure_folder() {
  detect; require_scripted
  if [[ "$BACKEND" == rclone ]]; then
    local matches action="reused"
    matches="$(rclone_folder_matches)"
    case "$matches" in
      0)
        rclone mkdir "$(rclone_folder_path)" "${RCLONE_FLAGS[@]}" || fallback "mkdir-failed"
        action="created" ;;
      1) ;;
      *)
        echo "DRIVE=duplicate folder=$GDRIVE_FOLDER_NAME count=$matches"
        echo "NEXT: do not create; ask the user to merge them (rclone dedupe --dedupe-mode interactive)."
        exit "$EXIT_DUPLICATE" ;;
    esac
    rclone_ensure_subdir "inbox"
    rclone_ensure_subdir "in-progress"
    rclone_ensure_subdir "done"
    echo "DRIVE=ok backend=rclone folder=$GDRIVE_FOLDER_NAME action=$action subdirs=inbox,in-progress,done"
    return 0
  fi

  local action="reused"
  if ! gdrive_resolve_project_folder; then
    local slug="${GDRIVE_FOLDER_NAME##*/}" created
    created="$(gdrive_call mutate mkdir "$slug" --parent "$GDRIVE_ROOT_ID")" || fallback "mkdir-project-failed"
    GDRIVE_FOLDER_ID="$(sed -nE 's/.*\(ID: ([^)]+)\).*/\1/p' <<<"$created" | head -n 1)"
    [[ -n "$GDRIVE_FOLDER_ID" ]] || fallback "mkdir-project-id-unparsed"
    action="created"
  fi
  gdrive_ensure_subdir "inbox" GDRIVE_INBOX_ID
  gdrive_ensure_subdir "in-progress" GDRIVE_IN_PROGRESS_ID
  gdrive_ensure_subdir "done" GDRIVE_DONE_ID
  echo "DRIVE=ok backend=gdrive folder=$GDRIVE_FOLDER_NAME id=$GDRIVE_FOLDER_ID action=$action"
  echo "GDRIVE_FOLDER_ID=$GDRIVE_FOLDER_ID"
  echo "GDRIVE_ROOT_ID=$GDRIVE_ROOT_ID"
  echo "GDRIVE_INBOX_ID=$GDRIVE_INBOX_ID"
  echo "GDRIVE_IN_PROGRESS_ID=$GDRIVE_IN_PROGRESS_ID"
  echo "GDRIVE_DONE_ID=$GDRIVE_DONE_ID"
}

cmd_ls() {
  detect; require_scripted
  if [[ "$BACKEND" == rclone ]]; then
    local base; base="$(rclone_folder_path)"
    echo "=== root ($GDRIVE_FOLDER_NAME) ==="
    rclone lsf "$base" "${RCLONE_FLAGS[@]}" || fallback "folder-missing-run-ensure-folder"
    echo "=== inbox ==="
    rclone lsf "$base/inbox" --files-only "${RCLONE_FLAGS[@]}" 2>/dev/null || echo "(no inbox/)"
    echo "=== in-progress ==="
    rclone lsf "$base/in-progress" --files-only "${RCLONE_FLAGS[@]}" 2>/dev/null || echo "(no in-progress/)"
    return 0
  fi

  gdrive_load_root_cache
  gdrive_resolve_subfolders
  echo "=== root ($GDRIVE_FOLDER_NAME) ==="
  printf '%s\n' "$GDRIVE_ROOT_CACHE" | awk -F'\t' 'NF>=4 {printf "%s\t%s\t%s\n",$1,$2,$4}'
  if [[ -n "$GDRIVE_INBOX_ID" ]]; then
    echo "=== inbox ==="
    gdrive_ls_tsv "$GDRIVE_INBOX_ID" | awk -F'\t' 'NF>=4 {printf "%s\t%s\t%s\n",$1,$2,$4}'
  fi
  if [[ -n "$GDRIVE_IN_PROGRESS_ID" ]]; then
    echo "=== in-progress ==="
    gdrive_ls_tsv "$GDRIVE_IN_PROGRESS_ID" | awk -F'\t' 'NF>=4 {printf "%s\t%s\t%s\n",$1,$2,$4}'
  fi
}

# Lightweight single-line check (TAB-separated to preserve spaces in filenames):
#   IN_PROGRESS<TAB><ref><TAB><name>
#   TASK<TAB><ref><TAB><name>
#   EMPTY
cmd_poll() {
  detect poll; require_scripted
  if [[ "$BACKEND" == rclone ]]; then
    local base f inprog inbox
    base="$(rclone_folder_path)"
    inprog="$(rclone lsf "$base/in-progress" --files-only "${RCLONE_FLAGS[@]}" 2>/dev/null || true)"
    while IFS= read -r f; do
      [[ -n "$f" ]] || continue
      printf 'IN_PROGRESS\tin-progress/%s\t%s\n' "$f" "$f"
      return 0
    done <<<"$inprog"

    inbox="$(rclone lsf "$base/inbox" --files-only "${RCLONE_FLAGS[@]}" 2>/dev/null || true)"
    while IFS= read -r f; do
      [[ -n "$f" ]] || continue
      printf 'TASK\tinbox/%s\t%s\n' "$f" "$f"
      return 0
    done <<<"$inbox"

    echo "EMPTY"
    return 0
  fi

  # gdrive backend: when subfolder IDs are cached in .agents/project.conf, skips root ls
  # (only 2 API calls per empty Watch-Loop tick instead of 3).
  local id mime mtime name ip_rows inbox_rows
  if [[ -z "$GDRIVE_INBOX_ID" || -z "$GDRIVE_IN_PROGRESS_ID" ]]; then
    gdrive_load_root_cache
    gdrive_resolve_subfolders
  fi

  if [[ -n "$GDRIVE_IN_PROGRESS_ID" ]]; then
    if [[ "$GDRIVE_INPROG_LOADED" -eq 1 ]]; then
      ip_rows="$GDRIVE_INPROG_CACHE"
    else
      ip_rows="$(gdrive_ls_tsv "$GDRIVE_IN_PROGRESS_ID")" || fallback "$(gdrive_error_reason)"
    fi
    while IFS=$'\t' read -r id mime mtime name; do
      [[ -n "$id" && "$mime" != "$FOLDER_MIME" ]] || continue
      printf 'IN_PROGRESS\t%s\t%s\n' "$id" "$name"
      return 0
    done <<<"$ip_rows"
  fi

  if [[ -n "$GDRIVE_INBOX_ID" ]]; then
    inbox_rows="$(gdrive_ls_tsv "$GDRIVE_INBOX_ID")" || fallback "$(gdrive_error_reason)"
    while IFS=$'\t' read -r id mime mtime name; do
      [[ -n "$id" && "$mime" != "$FOLDER_MIME" ]] || continue
      printf 'TASK\t%s\t%s\n' "$id" "$name"
      return 0
    done <<<"$inbox_rows"
  fi

  echo "EMPTY"
}

cmd_read() {
  local ref="${1-}"
  [[ -n "$ref" ]] || { echo "usage: drive-relay.sh read <ref>" >&2; exit "$EXIT_USAGE"; }
  detect direct; require_scripted
  if [[ "$BACKEND" == rclone ]]; then
    local base fname src
    base="$(rclone_folder_path)"
    fname="${ref##*/}"
    src="$base/$ref"
    if ! rclone_file_exists "$src" && rclone_file_exists "$base/in-progress/$fname"; then
      src="$base/in-progress/$fname"
    fi
    rclone cat "$src" "${RCLONE_FLAGS[@]}" || fallback "read-failed"
    return 0
  fi

  local info mime tmp_out fmt
  info="$(gdrive_call readonly info "$ref" --json)" || fallback "$(gdrive_error_reason)"
  if has jq; then
    mime="$(printf '%s' "$info" | jq -r '.mimeType // ""' 2>/dev/null || true)"
  elif has python3; then
    mime="$(printf '%s' "$info" | python3 -c 'import json,sys; print((json.load(sys.stdin) or {}).get("mimeType",""))' 2>/dev/null || true)"
  else
    mime=""
  fi
  tmp_out="$(make_tmp)"
  if [[ "$mime" == "$GDOC_MIME" ]]; then
    gdrive_call readonly export "$ref" "$tmp_out" --format md >/dev/null || fallback "export-failed"
    if [[ ! -s "$tmp_out" ]]; then
      gdrive_call readonly export "$ref" "$tmp_out" --format txt >/dev/null || fallback "export-failed"
    fi
  elif [[ "$mime" == application/vnd.google-apps.* ]]; then
    case "$mime" in
      application/vnd.google-apps.spreadsheet) fmt="csv" ;;
      *) fmt="txt" ;;
    esac
    gdrive_call readonly export "$ref" "$tmp_out" --format "$fmt" >/dev/null || fallback "export-failed"
  else
    if ! gdrive_call readonly download "$ref" --out "$tmp_out" >/dev/null; then
      if grep -qi "fileNotDownloadable\|Use Export" <<<"$GDRIVE_LAST_ERR"; then
        gdrive_call readonly export "$ref" "$tmp_out" --format md >/dev/null || fallback "export-failed"
        if [[ ! -s "$tmp_out" ]]; then
          gdrive_call readonly export "$ref" "$tmp_out" --format txt >/dev/null || fallback "export-failed"
        fi
      else
        fallback "download-failed"
      fi
    fi
  fi
  cat "$tmp_out"
}

cmd_queue() {
  detect poll; require_scripted
  local poll_line kind ref rest
  poll_line="$(cmd_poll)"
  IFS=$'\t' read -r kind ref rest <<<"$poll_line"
  case "$kind" in
    EMPTY)
      echo "QUEUE=empty (no pending tasks in $GDRIVE_FOLDER_NAME/inbox)"
      return 0 ;;
    IN_PROGRESS)
      echo "===== IN_PROGRESS $ref | $rest"
      cmd_read "$ref"
      return 0 ;;
    TASK)
      echo "===== TASK $ref | $rest"
      cmd_read "$ref"
      return 0 ;;
    *)
      echo "$poll_line"
      return 0 ;;
  esac
}

cmd_claim() {
  local ref="${1-}"
  [[ -n "$ref" ]] || { echo "usage: drive-relay.sh claim <ref>" >&2; exit "$EXIT_USAGE"; }
  detect direct; require_scripted
  if [[ "$BACKEND" == rclone ]]; then
    local base fname
    base="$(rclone_folder_path)"
    rclone_ensure_subdir "in-progress"
    fname="${ref##*/}"
    rclone moveto "$base/$ref" "$base/in-progress/$fname" "${RCLONE_FLAGS[@]}" || fallback "claim-failed"
    printf 'CLAIMED\tin-progress/%s\n' "$fname"
    return 0
  fi

  if [[ -z "$GDRIVE_IN_PROGRESS_ID" ]]; then
    gdrive_resolve_project_folder || fallback "folder-missing-run-ensure-folder"
    gdrive_ensure_subdir "in-progress" GDRIVE_IN_PROGRESS_ID
  fi
  gdrive_call mutate mv "$ref" "$GDRIVE_IN_PROGRESS_ID" >/dev/null || fallback "$(gdrive_error_reason)"
  printf 'CLAIMED\t%s\n' "$ref"
}

cmd_done() {
  local ref="${1-}" note="${2-}"
  [[ -n "$ref" ]] || { echo "usage: drive-relay.sh done <ref> [note]" >&2; exit "$EXIT_USAGE"; }
  detect direct; require_scripted
  if [[ "$BACKEND" == rclone ]]; then
    local base fname src
    base="$(rclone_folder_path)"
    rclone_ensure_subdir "done"
    fname="${ref##*/}"
    src="$base/$ref"
    # Accept either the original inbox/<name> ref or the post-claim in-progress/<name> ref.
    if ! rclone_file_exists "$src"; then
      if rclone_file_exists "$base/in-progress/$fname"; then
        src="$base/in-progress/$fname"
      elif rclone_file_exists "$base/inbox/$fname"; then
        src="$base/inbox/$fname"
      fi
    fi
    rclone moveto "$src" "$base/done/$fname" "${RCLONE_FLAGS[@]}" || fallback "done-move-failed"
    printf 'DONE\tdone/%s\n' "$fname"
    return 0
  fi

  if [[ -z "$GDRIVE_DONE_ID" ]]; then
    gdrive_resolve_project_folder || fallback "folder-missing-run-ensure-folder"
    gdrive_ensure_subdir "done" GDRIVE_DONE_ID
  fi
  gdrive_call mutate mv "$ref" "$GDRIVE_DONE_ID" >/dev/null || fallback "$(gdrive_error_reason)"
  if [[ -n "$note" ]]; then
    gdrive_call mutate add-comment "$ref" "$note" >/dev/null || true
  fi
  printf 'DONE\t%s\n' "$ref"
}

cmd_push() {
  local src="${1-}" fname
  [[ -n "$src" && -f "$src" ]] || { echo "usage: drive-relay.sh push <existing-file>" >&2; exit "$EXIT_USAGE"; }
  fname="$(basename "$src")"
  case "$fname" in
    HANDOFF.md) ;;
    *) echo "refused: only HANDOFF.md is pushed to the relay root (tasks go through inbox/)" >&2; exit "$EXIT_USAGE" ;;
  esac
  detect; require_scripted

  if [[ "$BACKEND" == rclone ]]; then
    [[ "$(rclone_folder_matches)" == 1 ]] || fallback "folder-missing-or-duplicate-run-ensure-folder"
    rclone copyto "$src" "$(rclone_folder_path)/$fname" "${RCLONE_FLAGS[@]}" || fallback "upload-failed"
    echo "DRIVE=ok backend=rclone pushed=$fname folder=$GDRIVE_FOLDER_NAME"
    return 0
  fi

  gdrive_load_root_cache
  local id mime mtime name matches=0 target_id=""
  while IFS=$'\t' read -r id mime mtime name; do
    [[ "$mime" != "$FOLDER_MIME" && "$name" == "$fname" ]] || continue
    matches=$((matches + 1))
    target_id="$id"
  done <<<"$GDRIVE_ROOT_CACHE"

  case "$matches" in
    0)
      gdrive_call mutate upload "$src" --parent "$GDRIVE_FOLDER_ID" >/dev/null || fallback "upload-failed"
      echo "DRIVE=ok backend=gdrive pushed=$fname action=created folder=$GDRIVE_FOLDER_NAME" ;;
    1)
      gdrive_call mutate update "$target_id" "$src" >/dev/null || fallback "update-failed"
      echo "DRIVE=ok backend=gdrive pushed=$fname action=updated id=$target_id folder=$GDRIVE_FOLDER_NAME" ;;
    *)
      echo "DRIVE=duplicate file=$fname count=$matches folder=$GDRIVE_FOLDER_NAME"
      echo "NEXT: remove duplicate $fname in Drive before pushing."
      exit "$EXIT_DUPLICATE" ;;
  esac
}

case "${1-}" in
  status) cmd_status ;;
  ensure-folder) cmd_ensure_folder ;;
  ls) cmd_ls ;;
  poll) cmd_poll ;;
  read) shift; cmd_read "$@" ;;
  queue) cmd_queue ;;
  claim) shift; cmd_claim "$@" ;;
  done) shift; cmd_done "$@" ;;
  push) shift; cmd_push "$@" ;;
  *) sed -n '2,25p' "$0" >&2; exit "$EXIT_USAGE" ;;
esac
