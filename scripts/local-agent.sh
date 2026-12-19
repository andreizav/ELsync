#!/usr/bin/env bash
# Run one routine task on the local Magnitude model (headless Claude Code).
# Usage: scripts/local-agent.sh [--read-only] [--model <id>] [--effort low|medium|high] "task text"
#   default      edits files in the ../<slug>-local worktree (branch local/routine), never commits
#   --read-only  analyses the main checkout, changes nothing
set -euo pipefail

BASE="${SERVEL_LOCAL_URL:-http://127.0.0.1:10100/inference}"
MODEL="${SERVEL_LOCAL_MODEL:-hf:unsloth/Qwen3.5-35B-A3B-GGUF/Qwen3.5-35B-A3B-UD-Q6_K_XL.gguf}"
EFFORT="${SERVEL_LOCAL_EFFORT:-low}"

die() { echo "local-agent: $*" >&2; exit 1; }

[ -z "${SERVEL_LOCAL_AGENT:-}" ] || die "refusing recursive call from inside local-agent"

read_only=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --read-only) read_only=1; shift ;;
    --model) [ "$#" -ge 2 ] || die "--model requires a value"; MODEL="$2"; shift 2 ;;
    --effort) [ "$#" -ge 2 ] || die "--effort requires a value"; EFFORT="$2"; shift 2 ;;
    --) shift; break ;;
    -*) die "unknown flag: $1" ;;
    *) break ;;
  esac
done
[ "$#" -eq 1 ] && [ -n "$1" ] || die 'usage: scripts/local-agent.sh [--read-only] [--model <id>] [--effort low|medium|high] "task text"'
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
live_log="${TMPDIR:-/tmp}/${slug}-local-agent.log"

echo "[local-agent] model=$MODEL effort=$EFFORT mode=$([ "$read_only" -eq 1 ] && echo read-only || echo edit) work=$work" | tee "$live_log"

format_stream() {
  python3 -u -c '
import json, sys

log_path = sys.argv[1]
streamed_text = False

def emit(text: str) -> None:
    sys.stdout.write(text)
    sys.stdout.flush()
    log_f.write(text)
    log_f.flush()

with open(log_path, "a", encoding="utf-8") as log_f:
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
                    emit(f"\n[local -> {name}] ")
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
                emit(f"\n[local error] {res_txt}\n")
            elif not streamed_text and res_txt:
                emit(res_txt + "\n")
            if dur_ms is not None:
                emit(f"\n[local-agent] finished in {dur_ms / 1000:.1f}s\n")
' "$live_log"
}

status=0
set +e
printf '%s' "$task" | env -u ANTHROPIC_API_KEY -u CLAUDECODE \
  SERVEL_LOCAL_AGENT=1 \
  ANTHROPIC_BASE_URL="$BASE/anthropic" \
  ANTHROPIC_AUTH_TOKEN=local \
  CLAUDE_CODE_MAX_CONTEXT_TOKENS="${SERVEL_LOCAL_CONTEXT:-262144}" \
  ANTHROPIC_DEFAULT_OPUS_MODEL="$MODEL" \
  ANTHROPIC_DEFAULT_SONNET_MODEL="$MODEL" \
  ANTHROPIC_DEFAULT_HAIKU_MODEL="$MODEL" \
  claude -p --model "$MODEL" --effort "$EFFORT" --tools "$tools" --permission-mode "$mode" \
  --output-format stream-json --verbose --include-partial-messages \
  --no-session-persistence --strict-mcp-config --append-system-prompt "$rules" \
  2> >(tee -a "$live_log" >&2) \
  | format_stream
status=${PIPESTATUS[1]}
set -e

if [ "$read_only" -eq 0 ]; then
  echo "--- changes in $work (uncommitted, review before merging)"
  git -C "$work" status --short
fi
exit "$status"
