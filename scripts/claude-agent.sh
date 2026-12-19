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
  perm_args=()
else
  work="$(dirname "$repo")/${slug}-claude"
  tools="Read,Glob,Grep,Edit,Write,Bash"
  mode="acceptEdits"
  # Allow only read-only verification commands (no git, no rm, no arbitrary shell).
  perm_args=(
    --allowedTools
    "Read" "Glob" "Grep" "Edit" "Write"
    "Bash(pnpm typecheck)"
    "Bash(pnpm lint)"
    "Bash(pnpm lint *)"
    "Bash(pnpm --filter * test*)"
    "Bash(pnpm --filter * build*)"
    --disallowedTools
    "Bash(git *)" "Bash(rm *)" "Bash(curl *)" "Bash(sh *)" "Bash(bash *)"
  )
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
- Before finishing, run targeted verification for the touched module using only the allowed pnpm commands (e.g. \`pnpm lint --quiet\`, \`pnpm typecheck\`, \`pnpm --filter <package> test -- --reporter=dot\`) so the diff is already green.
- Finish with a concise summary: changed files, verification results, key decisions, and any edge cases for the orchestrator to verify."

cd "$work"
err_file="$(mktemp "${TMPDIR:-/tmp}/claude-agent.XXXXXX")"
out_file="$(mktemp "${TMPDIR:-/tmp}/claude-agent.XXXXXX")"
live_log="${TMPDIR:-/tmp}/${slug}-claude-agent.log"
trap 'rm -f "$err_file" "$out_file"; cleanup' EXIT

echo "[claude-agent] model=$model effort=$effort mode=$([ "$read_only" -eq 1 ] && echo read-only || echo edit) work=$work" | tee "$live_log"

format_stream() {
  python3 -u -c '
import json, sys

out_path, log_path = sys.argv[1], sys.argv[2]
streamed_text = False

def emit(text: str) -> None:
    sys.stdout.write(text)
    sys.stdout.flush()
    out_f.write(text)
    out_f.flush()
    log_f.write(text)
    log_f.flush()

with open(out_path, "w", encoding="utf-8") as out_f, open(log_path, "a", encoding="utf-8") as log_f:
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except Exception:
            emit(raw)
            continue

        etype = ev.get("type")
        if etype == "stream_event":
            inner = ev.get("event") or {}
            itype = inner.get("type")
            if itype == "content_block_delta":
                delta = inner.get("delta") or {}
                if delta.get("type") == "text_delta":
                    txt = delta.get("text") or ""
                    if txt:
                        streamed_text = True
                        emit(txt)
            elif itype == "content_block_start":
                cb = inner.get("content_block") or {}
                if cb.get("type") == "tool_use":
                    name = cb.get("name", "tool")
                    emit(f"\n[claude -> {name}] ")
        elif etype == "assistant":
            msg = ev.get("message") or {}
            for block in msg.get("content") or []:
                btype = block.get("type")
                if btype == "tool_use":
                    inp = block.get("input") or {}
                    target = inp.get("file_path") or inp.get("path") or inp.get("pattern") or ""
                    if target:
                        emit(f"{target}\n")
                elif btype == "text" and not streamed_text:
                    txt = block.get("text") or ""
                    if txt:
                        emit(txt + "\n")
        elif etype == "result":
            dur_ms = ev.get("duration_ms")
            is_err = ev.get("is_error")
            res_txt = ev.get("result") or ""
            if is_err and res_txt:
                emit(f"\n[claude error] {res_txt}\n")
            elif not streamed_text and res_txt:
                emit(res_txt + "\n")
            if dur_ms is not None:
                emit(f"\n[claude-agent] finished in {dur_ms / 1000:.1f}s\n")
' "$out_file" "$live_log"
}

status=0
set +e
printf '%s' "$task" | run_with_timeout "$timeout_secs" \
  env -u CLAUDECODE SERVEL_CLAUDE_AGENT=1 \
  claude -p --model "$model" --effort "$effort" \
  --tools "$tools" --permission-mode "$mode" \
  ${perm_args[@]+"${perm_args[@]}"} \
  --output-format stream-json --verbose --include-partial-messages \
  --no-session-persistence --strict-mcp-config \
  --append-system-prompt "$rules" \
  2> >(tee "$err_file" | tee -a "$live_log" >&2) \
  | format_stream
status=${PIPESTATUS[1]}
set -e

if [ "$status" -ne 0 ]; then
  err_text="$(cat "$err_file" 2>/dev/null || true)"
  out_text="$(cat "$out_file" 2>/dev/null || true)"
  if grep -Eqi "not logged in|login|auth|unauthorized|rate.?limit|quota|credit|overloaded|usage limit" <<<"$err_text$out_text"; then
    unavailable "auth-or-quota-limit"
  fi
  exit "$status"
fi

if [ "$read_only" -eq 0 ]; then
  echo "--- changes in $work (uncommitted, review before merging)"
  git -C "$work" status --short
fi
exit 0
