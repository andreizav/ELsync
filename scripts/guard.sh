#!/usr/bin/env bash
# elsync — минималистичный статический сторож инвариантов и контекста тикета (0 токенов LLM).
#
#   scripts/guard.sh check           # полная статическая проверка (по умолчанию)
#   scripts/guard.sh staged          # быстрая проверка staged-изменений для pre-commit
#   scripts/guard.sh ticket <V3-NN>  # срез тикета из плана + git status/log (~25 строк)
#   scripts/guard.sh fat             # сводка файлов > 700 строк (Boy-scout)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail() {
  echo "GUARD FAIL: $*" >&2
  exit 1
}

check_secrets_and_env() {
  local staged_env
  staged_env="$(git diff --cached --name-only | grep -E '(^|/)\.env(\..+)?$' | grep -vE '\.env\.example$' || true)"
  [[ -z "$staged_env" ]] || fail "запрещено коммитить .env файлы: $staged_env"

  if git diff --cached -U0 | grep -E '^\+.*(-----BEGIN [A-Z ]*PRIVATE KEY-----|ELSYNC_MASTER_KEY=[0-9a-fA-F]{32,})' >/dev/null 2>&1; then
    fail "в staged-диффе обнаружен приватный ключ или литерал ELSYNC_MASTER_KEY"
  fi
}

check_banned_apis() {
  local hits=""
  if command -v rg >/dev/null 2>&1; then
    hits="$(rg -n --no-heading \
      -g '!*.spec.*' -g '!**/generated/**' -g '!**/dist/**' -g '!**/node_modules/**' \
      "(from ['\"](gramjs|@supabase/|@railway/)|require\(['\"](gramjs|@supabase/)|\.generateContent\s*\()" \
      apps packages 2>/dev/null || true)"
  else
    hits="$(grep -rnE "(from ['\"](gramjs|@supabase/|@railway/)|\.generateContent[[:space:]]*\()" apps packages 2>/dev/null | grep -vE '\.spec\.|/generated/|/dist/|/node_modules/' || true)"
  fi
  [[ -z "$hits" ]] || fail $'запрещённый API/пакет (GramJS / Supabase / Railway / generateContent):\n'"$hits"
}

check_new_files() {
  local f lines
  while IFS= read -r f; do
    [[ -n "$f" && -f "$f" ]] || continue
    case "$f" in
      apps/* | packages/*) ;;
      *) continue ;;
    esac
    case "$f" in
      *.spec.* | */generated/* | */migrations/* | *legacy*) continue ;;
    esac
    if [[ "$f" == *.ts || "$f" == *.py ]]; then
      lines="$(wc -l <"$f" | tr -d ' ')"
      if [[ "$lines" -gt 700 ]]; then
        fail "новый файл превышает лимит 700 строк ($lines): $f"
      fi
      if grep -nE '\b(PipelineDataPayload|Manipulator)\b' "$f" >/dev/null 2>&1; then
        fail "в новом файле использованы устаревшие V2-термины: $f"
      fi
    fi
  done < <(
    {
      git diff --cached --name-only --diff-filter=A
      git ls-files --others --exclude-standard
    } | sort -u
  )
}

warn_boy_scout() {
  local f lines
  while IFS= read -r f; do
    [[ -n "$f" && -f "$f" ]] || continue
    case "$f" in
      *.spec.* | */generated/* | *fixtures.ts | *.json) continue ;;
    esac
    if [[ "$f" == apps/*.ts || "$f" == packages/*.ts ]]; then
      lines="$(wc -l <"$f" | tr -d ' ')"
      if [[ "$lines" -gt 700 ]]; then
        echo "WARN [boy-scout]: затронут файл >700 строк ($lines): $f"
      fi
    fi
  done < <(
    {
      git diff --name-only
      git diff --cached --name-only
    } | sort -u
  )
}

show_ticket() {
  local id="${1:-}"
  [[ -n "$id" ]] || fail "укажите ID тикета, например: pnpm ticket V3-20"
  echo "=== Git ==="
  git status -sb
  git log -n 3 --oneline
  echo "=== Plan: $id ==="
  awk -v id="$id" '
    index($0, "**" id " ") || index($0, "**" id "—") { found=1; print; next }
    found && (/^- \[/ || /^### / || /^## /) { exit }
    found { print }
  ' docs/v3-refactor-plan.md
}

show_fat() {
  git ls-files 'apps/**/*.ts' 'packages/**/*.ts' |
    grep -Ev '\.spec\.ts$|/generated/|fixtures\.ts$' |
    xargs wc -l |
    awk '$1 > 700 && $2 != "total" { printf "%5d  %s\n", $1, $2 }' |
    sort -rn
}

cmd="${1:-check}"
[[ $# -gt 0 ]] && shift

case "$cmd" in
  check)
    check_secrets_and_env
    check_banned_apis
    check_new_files
    warn_boy_scout
    ;;
  staged)
    check_secrets_and_env
    check_new_files
    staged_sh="$(git diff --cached --name-only --diff-filter=ACM | grep -E '^(scripts/.*\.sh|\.githooks/.*)$' || true)"
    if [[ -n "$staged_sh" ]]; then
      # shellcheck disable=SC2086
      bash -n $staged_sh
    fi
    ;;
  ticket) show_ticket "${1:-}" ;;
  fat) show_fat ;;
  *)
    sed -n '2,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
