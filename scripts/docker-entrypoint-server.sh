#!/usr/bin/env bash
# elsync server entrypoint (§15.1). Репозиторий примонтирован в $ELSYNC_REPO_DIR.
#   start   (по умолчанию) — install+build при смене HEAD → prisma migrate deploy → seed → node
#   prepare — только install+build (bootstrap.sh вызывает до первого `up`, без БД)
#   worker  — процесс Queue Mode `worker` (V3-12): ждёт сборку HEAD (её делает server), без миграций
#   <cmd>   — выполнить произвольную команду в окружении образа
# Сборка запускается до миграций: если код не собрался, схема БД не трогается.
# Выход сервера с кодом 75 = запрошенный перезапуск после публикации (restart: unless-stopped).
set -euo pipefail

REPO_DIR="${ELSYNC_REPO_DIR:-/srv/elsync/repo}"
MARKER_DIR="$REPO_DIR/.elsync"
MARKER="$MARKER_DIR/built-commit"

log() { printf '[elsync-entrypoint] %s\n' "$*" >&2; }

cd "$REPO_DIR"
HEAD_COMMIT="$(git rev-parse HEAD)"

prepare() {
  local built=""
  if [[ -f "$MARKER" ]]; then built="$(<"$MARKER")"; fi
  if [[ "$built" == "$HEAD_COMMIT" && -d node_modules && -f apps/server/dist/main.js ]]; then
    log "сборка актуальна (${HEAD_COMMIT:0:12})"
    return 0
  fi
  log "pnpm install (${HEAD_COMMIT:0:12})"
  # devDependencies нужны для сборки, поэтому NODE_ENV здесь не production.
  NODE_ENV=development pnpm install --frozen-lockfile --prefer-offline
  log "pnpm build"
  pnpm build
  mkdir -p "$MARKER_DIR"
  printf '%s\n' "$HEAD_COMMIT" >"$MARKER"
  log "сборка готова"
}

migrate() {
  if [[ -f apps/server/prisma/schema.prisma ]]; then
    log "prisma migrate deploy"
    pnpm --filter server exec prisma migrate deploy
    # Seed идемпотентен: дописывает tenant/OWNER/устройство и обновляет встроенные элементы и
    # определения настроек из кода; пользовательские изменения не трогает.
    log "prisma db seed"
    pnpm --filter server exec prisma db seed
  fi
}

case "${1:-start}" in
  prepare)
    prepare
    ;;
  start)
    prepare
    migrate
    export ELSYNC_GIT_COMMIT="$HEAD_COMMIT"
    export NODE_ENV=production
    exec node --enable-source-maps apps/server/dist/main.js
    ;;
  worker)
    # Сборку и миграции выполняет server; воркер только ждёт готовый dist текущего HEAD.
    deadline=$((SECONDS + ${ELSYNC_WORKER_BUILD_WAIT_S:-900}))
    until [[ -f "$MARKER" && "$(<"$MARKER")" == "$HEAD_COMMIT" && -f apps/server/dist/main.js ]]; do
      if ((SECONDS >= deadline)); then
        log "сборка ${HEAD_COMMIT:0:12} не появилась — выходим"
        exit 1
      fi
      sleep 3
    done
    export ELSYNC_GIT_COMMIT="$HEAD_COMMIT"
    export ELSYNC_PROCESS_ROLE=worker
    export NODE_ENV=production
    exec node --enable-source-maps apps/server/dist/main.js
    ;;
  *)
    exec "$@"
    ;;
esac
