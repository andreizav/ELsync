#!/usr/bin/env bash
# Run one scoped task on Claude Code CLI (headless, isolated worktree).
# Usage: scripts/claude-agent.sh [--read-only] [--model sonnet|opus|haiku] [--effort low|medium|high] "task text"
#   default      edits files in the ../<slug>-claude worktree (branch claude/task), never commits/pushes
#   --read-only  analyses the main checkout, changes nothing
#
# Exit codes:
#   0  completed
#   1  usage / runtime error
#   2  unavailable (claude CLI missing, not authenticated, or quota/rate limit reached -> orchestrator fallback)
set -euo pipefail

die() { echo "claude-agent: $*" >&2; exit 1; }
unavailable() { echo "claude-agent: unavailable ($*)" >&2; exit 2; }

[ -z "${SERVEL_CLAUDE_AGENT:-}" ] || die "refusing recursive call from inside claude-agent"
command -v claude >/dev/null 2>&1 || unavailable "claude CLI not installed"

read_only=0
model="${SERVEL_CLAUDE_MODEL:-sonnet}"
effort="${SERVEL_CLAUDE_EFFORT:-medium}"
timeout_secs="${SERVEL_CLAUDE_TIMEOUT:-600}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --read-only) read_only=1; shift ;;
    --model) [ "$#" -ge 2 ] || die "--model requires a value"; model="$2"; shift 2 ;;
    --effort) [ "$#" -ge 2 ] || die "--effort requires a value"; effort="$2"; shift 2 ;;
    --) shift; break ;;
    -*) die "unknown flag: $1" ;;
    *) break ;;
  esac
done

[ "$#" -eq 1 ] && [ -n "$1" ] || die 'usage: scripts/claude-agent.sh [--read-only] [--model sonnet|opus|haiku] [--effort low|medium|high] "task text"'
task="$1"

run_with_timeout() {
  local secs="$1"; shift
  if command -v timeout >/dev/null 2>&1; then timeout "$secs" "$@"
  elif command -v gtimeout >/dev/null 2>&1; then gtimeout "$secs" "$@"
  else "$@"
  fi
}

repo="$(cd "$(dirname "$0")/.." && pwd)"
slug="$(basename "$repo")"
lock=""

cleanup() {
  [ -n "$lock" ] && rmdir "$lock" 2>/dev/null || true
}
trap cleanup EXIT

if [ "$read_only" -eq 1 ]; then
  work="$repo"
  tools="Read,Glob,Grep"
  mode="default"
else
  work="$(dirname "$repo")/${slug}-claude"
  tools="Read,Glob,Grep,Edit,Write"
  mode="acceptEdits"
  if [ ! -d "$work" ]; then
    if git -C "$repo" show-ref --quiet refs/heads/claude/task; then
      git -C "$repo" worktree add "$work" claude/task >&2
    else
      git -C "$repo" worktree add "$work" -b claude/task >&2
    fi
  fi
  lock="$(git -C "$work" rev-parse --absolute-git-dir)/claude-agent.lock"
  mkdir "$lock" 2>/dev/null || die "another task is running (stale lock: rmdir '$lock')"
  if [ -z "$(git -C "$work" status --porcelain)" ]; then
    git -C "$work" merge --ff-only --quiet main 2>/dev/null ||
      echo "claude-agent: claude/task has diverged from main, working on it as is" >&2
  else
    echo "claude-agent: worktree has unreviewed changes, adding to them" >&2
  fi
fi

rules="You are a delegated Claude Code implementation worker operating under an orchestrator.
This overrides the commit/handoff steps in CLAUDE.md:
- Do NOT run git commit, git push, or edit HANDOFF.md.
- Work strictly inside the current directory and touch at most ONE module unless the prompt explicitly states otherwise.
- Preserve Zero-Seed, Action-First, strict typing, validation, and security.
- Finish with a concise summary: changed files, key decisions, and any edge cases for the orchestrator to verify."

cd "$work"
err_file="$(mktemp "${TMPDIR:-/tmp}/claude-agent.XXXXXX")"
out_file="$(mktemp "${TMPDIR:-/tmp}/claude-agent.XXXXXX")"
trap 'rm -f "$err_file" "$out_file"; cleanup' EXIT

status=0
printf '%s' "$task" | run_with_timeout "$timeout_secs" \
  env -u CLAUDECODE SERVEL_CLAUDE_AGENT=1 \
  claude -p --model "$model" --effort "$effort" \
  --tools "$tools" --permission-mode "$mode" \
  --no-session-persistence --strict-mcp-config \
  --append-system-prompt "$rules" >"$out_file" 2>"$err_file" || status=$?

cat "$out_file"
if [ "$status" -ne 0 ]; then
  err_text="$(cat "$err_file" 2>/dev/null || true)"
  [ -n "$err_text" ] && printf '%s\n' "$err_text" >&2
  if grep -Eqi "not logged in|login|auth|unauthorized|rate.?limit|quota|credit|overloaded|usage limit" <<<"$err_text$(cat "$out_file" 2>/dev/null || true)"; then
    unavailable "auth-or-quota-limit"
  fi
  exit "$status"
fi

if [ "$read_only" -eq 0 ]; then
  echo "--- changes in $work (uncommitted, review before merging)"
  git -C "$work" status --short
fi
exit 0
