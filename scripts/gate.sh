#!/usr/bin/env bash
# elsync — тихий прогон всех гейтов (полный вывод в /tmp/elsync-gate.log, в stdout только итог/ошибки).
#
#   pnpm gate [--ci] [--int] [--e2e] [--e2e-full]
#
# Экономит контекст агента: вместо тысяч строк сборки/тестов выводит 1 строку на шаг
# или последние 40 строк упавшего шага.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${ELSYNC_DEV_LOG_DIR:-/tmp}"

case "$LOG_DIR" in
  "$ROOT" | "$ROOT"/*)
    echo "ELSYNC_DEV_LOG_DIR не может быть внутри репозитория: $LOG_DIR" >&2
    exit 1
    ;;
esac

mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/elsync-gate.log"
STEP_LOG="$LOG_DIR/elsync-gate-step.log"
: >"$LOG"

CI_MODE=0
RUN_INT=0
RUN_E2E=0
RUN_E2E_FULL=0

for arg in "$@"; do
  case "$arg" in
    --ci) CI_MODE=1 ;;
    --int) RUN_INT=1 ;;
    --e2e) RUN_E2E=1 ;;
    --e2e-full) RUN_E2E_FULL=1 ;;
    -h | --help)
      sed -n '2,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Неизвестный флаг: $arg" >&2
      exit 1
      ;;
  esac
done

START_ALL=$SECONDS

run_step() {
  local name="$1"
  shift
  local t0=$SECONDS dt
  : >"$STEP_LOG"
  printf '\n=== [%s] %s ===\n' "$name" "$*" >>"$LOG"
  if (cd "$ROOT" && "$@") >"$STEP_LOG" 2>&1; then
    cat "$STEP_LOG" >>"$LOG"
    dt=$((SECONDS - t0))
    printf '✓ %-14s (%ss)\n' "$name" "$dt"
    grep '^WARN ' "$STEP_LOG" || true
  else
    local rc=$?
    cat "$STEP_LOG" >>"$LOG"
    dt=$((SECONDS - t0))
    printf '✗ %-14s FAILED (%ss, rc=%s) — лог: %s\n' "$name" "$dt" "$rc" "$LOG" >&2
    tail -n 40 "$STEP_LOG" >&2
    rm -f "$STEP_LOG"
    exit "$rc"
  fi
}

check_shell() {
  bash -n scripts/*.sh .githooks/pre-commit .githooks/commit-msg
  if command -v shellcheck >/dev/null 2>&1; then
    shellcheck scripts/*.sh .githooks/pre-commit .githooks/commit-msg
  fi
}

if [[ "$CI_MODE" -eq 0 ]]; then
  run_step "format" pnpm format
fi
run_step "guard" bash scripts/guard.sh check
run_step "build" pnpm build
run_step "typecheck" pnpm typecheck
run_step "test" pnpm test
run_step "lint" pnpm lint
run_step "lint:sh" check_shell
run_step "format:check" pnpm format:check

if [[ "$RUN_INT" -eq 1 ]]; then
  run_step "test:int" pnpm test:int
fi
if [[ "$RUN_E2E" -eq 1 ]]; then
  run_step "test:e2e" pnpm test:e2e
fi
if [[ "$RUN_E2E_FULL" -eq 1 ]]; then
  run_step "test:e2e:full" pnpm test:e2e:full
fi

rm -f "$STEP_LOG"
printf 'GATE OK (%ss) — log: %s\n' "$((SECONDS - START_ALL))" "$LOG"
