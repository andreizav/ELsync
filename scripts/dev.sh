#!/usr/bin/env bash
# elsync — локальные dev-серверы в фоне, вывод только в /tmp/elsync-<service>.log.
#
#   scripts/dev.sh start   [service...]   # по умолчанию все: shared server web ai-worker
#   scripts/dev.sh stop    [service...]
#   scripts/dev.sh restart [service...]
#   scripts/dev.sh status
#   scripts/dev.sh logs    <service>      # tail -n 50 (полные логи в репо/.ai/ не пишутся)
#
# Логи и pid-файлы живут в $ELSYNC_DEV_LOG_DIR (по умолчанию /tmp), никогда в репозитории.
# Переменные из корневого .env (если есть) экспортируются в окружение сервисов.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG_DIR="${ELSYNC_DEV_LOG_DIR:-/tmp}"
ALL_SERVICES=(shared server web ai-worker)

case "$LOG_DIR" in
  "$ROOT" | "$ROOT"/*)
    echo "ELSYNC_DEV_LOG_DIR не может быть внутри репозитория: $LOG_DIR" >&2
    exit 1
    ;;
esac

filter_of() {
  case "$1" in
    shared) echo "@elsync/shared" ;;
    server | web | ai-worker) echo "$1" ;;
    *)
      echo "Неизвестный сервис: $1 (доступны: ${ALL_SERVICES[*]})" >&2
      exit 1
      ;;
  esac
}

# Сервисы сами корневой .env не читают — экспортируем его в окружение процесса сервиса.
load_env() {
  if [[ -f "$ROOT/.env" ]]; then
    set -a
    # shellcheck disable=SC1091
    . "$ROOT/.env"
    set +a
  fi
}

log_file() { echo "$LOG_DIR/elsync-$1.log"; }
pid_file() { echo "$LOG_DIR/elsync-$1.pid"; }

is_running() {
  local pf pid
  pf="$(pid_file "$1")"
  [[ -f "$pf" ]] || return 1
  pid="$(cat "$pf")"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

start_one() {
  local svc="$1" filter log
  filter="$(filter_of "$svc")"
  log="$(log_file "$svc")"
  if is_running "$svc"; then
    echo "$svc: уже запущен (pid $(cat "$(pid_file "$svc")"))"
    return 0
  fi
  : >"$log"
  # set -m: фоновая задача получает собственную группу процессов (pgid = pid),
  # чтобы stop гасил и дочерние процессы (tsc --watch, node --watch, ng serve, uvicorn).
  set -m
  (
    cd "$ROOT"
    load_env
    exec pnpm --filter "$filter" dev
  ) >>"$log" 2>&1 </dev/null &
  local pid=$!
  set +m
  echo "$pid" >"$(pid_file "$svc")"
  echo "$svc: запущен (pid $pid), лог $log"
}

stop_one() {
  local svc="$1" pf pid
  pf="$(pid_file "$svc")"
  if ! is_running "$svc"; then
    rm -f "$pf"
    echo "$svc: не запущен"
    return 0
  fi
  pid="$(cat "$pf")"
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.25
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$pf"
  echo "$svc: остановлен"
}

status_all() {
  local svc
  for svc in "${ALL_SERVICES[@]}"; do
    if is_running "$svc"; then
      echo "$svc: running (pid $(cat "$(pid_file "$svc")")) $(log_file "$svc")"
    else
      echo "$svc: stopped"
    fi
  done
}

services_or_all() {
  if [[ $# -gt 0 ]]; then printf '%s\n' "$@"; else printf '%s\n' "${ALL_SERVICES[@]}"; fi
}

start_many() {
  local svc list=()
  while IFS= read -r svc; do list+=("$svc"); done < <(services_or_all "$@")
  # server/web зависят от packages/shared/dist — собираем один раз до старта.
  (cd "$ROOT" && pnpm --filter @elsync/shared build) >>"$(log_file shared)" 2>&1 || {
    echo "Сборка @elsync/shared упала, см. tail -n 50 $(log_file shared)" >&2
    exit 1
  }
  for svc in "${list[@]}"; do start_one "$svc"; done
}

stop_many() {
  local svc
  while IFS= read -r svc; do stop_one "$svc"; done < <(services_or_all "$@")
}

mkdir -p "$LOG_DIR"
cmd="${1:-}"
[[ $# -gt 0 ]] && shift

case "$cmd" in
  start) start_many "$@" ;;
  stop) stop_many "$@" ;;
  restart)
    stop_many "$@"
    start_many "$@"
    ;;
  status) status_all ;;
  logs)
    [[ $# -eq 1 ]] || {
      echo "Использование: $0 logs <service>" >&2
      exit 1
    }
    filter_of "$1" >/dev/null
    tail -n 50 "$(log_file "$1")"
    ;;
  *)
    sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
