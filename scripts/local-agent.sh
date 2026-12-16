#!/usr/bin/env bash
# Run one routine task on the local Magnitude model (headless Claude Code).
# Usage: scripts/local-agent.sh [--read-only] "task text"
#   default      edits files in the ../servel-local worktree (branch local/routine), never commits
#   --read-only  analyses the main checkout, changes nothing
set -euo pipefail

BASE="${SERVEL_LOCAL_URL:-http://127.0.0.1:10100/inference}"
MODEL="${SERVEL_LOCAL_MODEL:-hf:AtomicChat/Qwen3.8-Flash-Next-GGUF/Qwen3.8-Flash-Next-AD-5.00bpw-Q5_K_M-M64-00001-of-00003.gguf}"

die() { echo "local-agent: $*" >&2; exit 1; }

[ -z "${SERVEL_LOCAL_AGENT:-}" ] || die "refusing recursive call from inside local-agent"

read_only=0
if [ "${1:-}" = "--read-only" ]; then read_only=1; shift; fi
[ "$#" -eq 1 ] && [ -n "$1" ] || die 'usage: scripts/local-agent.sh [--read-only] "task text"'
task="$1"

curl -sf -m 5 "$BASE/v1/models" >/dev/null || die "Magnitude is not reachable at $BASE"

repo="$(cd "$(dirname "$0")/.." && pwd)"
slug="$(basename "$repo")"
if [ "$read_only" -eq 1 ]; then
  work="$repo"
  tools="Read,Glob,Grep"
  mode="default"
else
  work="$(dirname "$repo")/${slug}-local"
  tools="Read,Glob,Grep,Edit,Write"
  mode="acceptEdits"
  if [ ! -d "$work" ]; then
    if git -C "$repo" show-ref --quiet refs/heads/local/routine; then
      git -C "$repo" worktree add "$work" local/routine >&2
    else
      git -C "$repo" worktree add "$work" -b local/routine >&2
    fi
  fi
  lock="$(git -C "$work" rev-parse --absolute-git-dir)/local-agent.lock"
  mkdir "$lock" 2>/dev/null || die "another task is running (stale lock: rmdir '$lock')"
  trap 'rmdir "$lock"' EXIT
  if [ -z "$(git -C "$work" status --porcelain)" ]; then
    git -C "$work" merge --ff-only --quiet main 2>/dev/null ||
      echo "local-agent: local/routine has diverged from main, working on it as is" >&2
  else
    echo "local-agent: worktree has unreviewed changes, adding to them" >&2
  fi
fi

rules="You are the Local Model: a routine assistant, not the Senior Implementation Engineer.
This overrides the execution protocol in CLAUDE.md: do not commit, do not rewrite HANDOFF.md, do not run tests.
Allowed: docs, docstrings, .env.example, JSON/YAML templates, test data factories, simple types and utilities.
Refuse security logic, DB migrations, Docker/Traefik, Hot-Swap and multi-file refactors.
Work only inside the current directory. Finish with a short list of changed files and anything you could not verify."

cd "$work"
status=0
printf '%s' "$task" | env -u ANTHROPIC_API_KEY -u CLAUDECODE \
  SERVEL_LOCAL_AGENT=1 \
  ANTHROPIC_BASE_URL="$BASE/anthropic" \
  ANTHROPIC_AUTH_TOKEN=local \
  CLAUDE_CODE_MAX_CONTEXT_TOKENS="${SERVEL_LOCAL_CONTEXT:-262144}" \
  ANTHROPIC_DEFAULT_OPUS_MODEL="$MODEL" \
  ANTHROPIC_DEFAULT_SONNET_MODEL="$MODEL" \
  ANTHROPIC_DEFAULT_HAIKU_MODEL="$MODEL" \
  claude -p --model "$MODEL" --tools "$tools" --permission-mode "$mode" \
  --no-session-persistence --strict-mcp-config --append-system-prompt "$rules" || status=$?

if [ "$read_only" -eq 0 ]; then
  echo "--- changes in $work (uncommitted, review before merging)"
  git -C "$work" status --short
fi
exit "$status"
