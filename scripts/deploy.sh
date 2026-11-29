#!/usr/bin/env bash
# elsync — обновление из GitHub (origin/main), §15.3.
#   1. Проверки: чистая рабочая копия, ветка main, нет активной публикации (health.publishing).
#   2. Staging: git worktree с origin/main → install/build/typecheck/test в контейнере server.
#      Красное — стоп, main не тронут.
#   3. Бэкап БД (pg_dump → backups/<ts>.sql.gz, хранятся 7 последних) — до изменения main.
#   4. Слияние: ff-only, либо обычный merge при локальных merge-коммитах публикаций;
#      конфликт → merge --abort и стоп.
#   5. docker compose build + up -d, перезапуск server (entrypoint пересобирает код), ожидание health.
#   6. Провал health → откат кода revert-коммитом и повторный запуск. git reset --hard не используется;
#      БД из бэкапа восстанавливается только вручную.
# Push в GitHub не выполняется (публикации рутин остаются локальными).
#
# Запуск: от владельца репозитория (в группе docker) или через sudo — git-команды
# всё равно выполняются от владельца, чтобы не появлялись файлы root в репозитории.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
ENV_FILE="$ROOT/.env"
COMPOSE_FILE="$ROOT/docker/docker-compose.yml"
STAGING_NAME=".deploy-staging"
STAGING_DIR="$ROOT/$STAGING_NAME"
BACKUP_DIR="$ROOT/backups"
KEEP_BACKUPS=7
HEALTH_TIMEOUT="${ELSYNC_HEALTH_TIMEOUT:-300}"
OWNER_UID="$(stat -c %u "$ROOT")"

PREV_HEAD=""
NEW_HEAD=""
MERGE_MODE=""
BACKUP_FILE=""
GIT_IDENTITY=()

log() { printf '[deploy] %s\n' "$*" >&2; }
warn() { printf '[deploy] WARN: %s\n' "$*" >&2; }
die() {
  printf '[deploy] ERROR: %s\n' "$*" >&2
  exit 1
}

# Команды, создающие файлы в репозитории, выполняются от его владельца.
as_owner() {
  if [[ "$(id -u)" -eq 0 && "$OWNER_UID" != "0" ]]; then
    sudo -u "#$OWNER_UID" -H -- "$@"
  else
    "$@"
  fi
}

git_() { as_owner git -C "$ROOT" "$@"; }

compose() {
  docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
}

# up -d ждёт healthy зависимостей; при crash loop server это ожидание не кончается само.
compose_up() {
  timeout "$HEALTH_TIMEOUT" docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d
}

env_get() {
  { grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" "$ENV_FILE" || true; } |
    tail -n 1 | sed -E "s/^[^=]*=//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}

server_url() {
  local port
  port="$(env_get SERVER_PORT)"
  printf 'http://127.0.0.1:%s/api/v1/health' "${port:-3000}"
}

cleanup_staging() {
  if [[ -e "$STAGING_DIR" ]]; then
    git_ worktree remove --force "$STAGING_DIR" >/dev/null 2>&1 || true
    git_ worktree prune >/dev/null 2>&1 || true
  fi
}

# ---------------------------------------------------------------- 1. проверки

preflight() {
  [[ -f "$ENV_FILE" ]] || die "$ENV_FILE не найден — сначала scripts/bootstrap.sh"
  command -v docker >/dev/null 2>&1 || die "docker не найден"
  docker info >/dev/null 2>&1 || die "нет доступа к Docker: запустите через sudo или добавьте пользователя в группу docker"

  as_owner mkdir -p "$ROOT/.elsync"
  as_owner touch "$ROOT/.elsync/deploy.lock"
  exec 9>>"$ROOT/.elsync/deploy.lock"
  flock -n 9 || die "deploy.sh уже выполняется"

  local dirty
  dirty="$(git_ status --porcelain)"
  [[ -z "$dirty" ]] || die "рабочая копия не чистая:
$dirty"
  [[ "$(git_ rev-parse --abbrev-ref HEAD)" == "main" ]] || die "текущая ветка не main"

  local health
  health="$(curl -fsS --max-time 5 "$(server_url)" 2>/dev/null || true)"
  if [[ -z "$health" ]]; then
    warn "server не отвечает на /api/v1/health — продолжаю (публикация не может идти без сервера)"
  elif [[ "$health" == *'"publishing":true'* ]]; then
    die "идёт публикация рутины (publishing=true) — повторите позже"
  fi

  if [[ -z "$(git_ config user.email || true)" ]]; then
    GIT_IDENTITY=(-c "user.name=elsync deploy" -c "user.email=deploy@elsync.local")
  fi
}

# ---------------------------------------------------------------- 2. staging

staging_check() {
  log "git fetch origin"
  git_ fetch --prune origin
  if git_ merge-base --is-ancestor origin/main HEAD; then
    log "main уже содержит origin/main — обновлять нечего"
    exit 0
  fi

  cleanup_staging
  trap cleanup_staging EXIT
  log "staging: worktree $STAGING_NAME @ $(git_ rev-parse --short origin/main)"
  git_ worktree add --detach "$STAGING_DIR" origin/main >/dev/null

  # Проверки — в образе server (на хосте нет node/pnpm); репозиторий уже смонтирован в контейнер.
  log "staging: pnpm install && build && typecheck && test"
  if ! compose run --rm --no-deps -T --entrypoint bash -w "/srv/elsync/repo/$STAGING_NAME" server \
    -c 'set -e; NODE_ENV=development pnpm install --frozen-lockfile --prefer-offline && pnpm build && pnpm typecheck && pnpm test'; then
    die "staging-проверка красная — main не изменён"
  fi
  cleanup_staging
  trap - EXIT
  log "staging: зелёный"
}

# ---------------------------------------------------------------- 3. бэкап

backup_db() {
  as_owner mkdir -p "$BACKUP_DIR"
  as_owner chmod 700 "$BACKUP_DIR"
  BACKUP_FILE="$BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
  compose up -d --wait postgres >/dev/null
  log "бэкап БД → $BACKUP_FILE"
  # shellcheck disable=SC2016 # $1 раскрывается во вложенном sh
  compose exec -T postgres pg_dump -U elsync -d elsync | gzip -9 |
    as_owner sh -c 'umask 077 && cat >"$1"' sh "$BACKUP_FILE" || {
    rm -f "$BACKUP_FILE"
    die "pg_dump не удался — main не изменён"
  }
  local old
  old="$(find "$BACKUP_DIR" -maxdepth 1 -name '*.sql.gz' -type f | sort -r | tail -n +$((KEEP_BACKUPS + 1)))"
  if [[ -n "$old" ]]; then
    printf '%s\n' "$old" | while IFS= read -r f; do rm -f -- "$f"; done
  fi
}

# ---------------------------------------------------------------- 4. слияние

merge_origin() {
  PREV_HEAD="$(git_ rev-parse HEAD)"
  if [[ "$(git_ rev-list --count origin/main..HEAD)" == "0" ]]; then
    MERGE_MODE="ff"
    git_ merge --ff-only origin/main
  else
    # Локальные merge-коммиты публикаций рутин: обычный merge, без force и rebase.
    MERGE_MODE="merge"
    if ! git_ "${GIT_IDENTITY[@]}" merge --no-ff --no-edit origin/main; then
      git_ merge --abort || true
      die "конфликт при слиянии origin/main — main не изменён. Разрешите вручную: git merge origin/main"
    fi
  fi
  NEW_HEAD="$(git_ rev-parse HEAD)"
  log "main: ${PREV_HEAD:0:12} → ${NEW_HEAD:0:12} ($MERGE_MODE)"
}

# ---------------------------------------------------------------- 5. запуск и health

wait_healthy() {
  local expect_commit="$1" cid status="" restarts=0 first="" deadline=$((SECONDS + HEALTH_TIMEOUT)) health
  local fmt='{{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}'
  cid="$(compose ps -q server)"
  [[ -n "$cid" ]] || return 1
  while ((SECONDS < deadline)); do
    read -r restarts status <<<"$(docker inspect -f "$fmt" "$cid" 2>/dev/null || echo "0 unknown")"
    if [[ -z "$first" ]]; then first="$restarts"; fi
    # restart: unless-stopped перезапускает упавший процесс — crash loop не ждём до таймаута.
    if ((restarts - first >= 3)); then
      warn "server в crash loop (перезапусков: $((restarts - first)))"
      return 1
    fi
    if [[ "$status" == "healthy" ]]; then
      health="$(curl -fsS --max-time 5 "$(server_url)" 2>/dev/null || true)"
      if [[ -z "$expect_commit" || "$health" == *"\"gitCommit\":\"$expect_commit\""* ]]; then
        return 0
      fi
    elif [[ "$status" == "exited" || "$status" == "dead" ]]; then
      return 1
    fi
    sleep 3
  done
  return 1
}

restart_stack() {
  local before after
  before="$(compose ps -q server 2>/dev/null || true)"
  compose build || return 1
  # up -d ждёт healthy server (от него зависит web); его провал не должен обрывать скрипт до отката.
  compose_up || warn "docker compose up -d завершился с ошибкой или по таймауту"
  after="$(compose ps -q server 2>/dev/null || true)"
  # Код смонтирован с хоста: если compose не пересоздал server, перезапускаем его явно,
  # чтобы entrypoint собрал новый HEAD. Пересозданный контейнер уже стартовал с новым кодом.
  if [[ -n "$after" && "$before" == "$after" ]]; then
    compose restart server || warn "docker compose restart server завершился с ошибкой"
  fi
}

rollback() {
  warn "server не стал healthy на ${NEW_HEAD:0:12} — откат кода revert-коммитом"
  compose logs --tail 80 server >&2 || true
  if [[ "$MERGE_MODE" == "merge" ]]; then
    git_ "${GIT_IDENTITY[@]}" revert --no-edit -m 1 "$NEW_HEAD"
  elif [[ -z "$(git_ rev-list --merges "$PREV_HEAD..$NEW_HEAD")" ]]; then
    git_ "${GIT_IDENTITY[@]}" revert --no-edit "$PREV_HEAD..$NEW_HEAD"
  else
    # В диапазоне fast-forward есть merge-коммиты: один коммит, возвращающий дерево PREV_HEAD.
    git_ read-tree -u --reset "$PREV_HEAD"
    git_ "${GIT_IDENTITY[@]}" commit --no-verify -m "revert: откат деплоя ${NEW_HEAD:0:12} → ${PREV_HEAD:0:12}"
  fi
  restart_stack || warn "пересборка образов после отката не удалась"
  if wait_healthy ""; then
    log "откат выполнен, server healthy на $(git_ rev-parse --short HEAD)"
  else
    warn "server не поднялся и после отката — смотрите: docker compose --env-file .env -f docker/docker-compose.yml logs server"
  fi
  die "деплой ${NEW_HEAD:0:12} откатан. Миграции БД не откатываются автоматически; бэкап: $BACKUP_FILE
  Восстановление вручную: gunzip -c $BACKUP_FILE | docker compose --env-file .env -f docker/docker-compose.yml exec -T postgres psql -U elsync -d elsync
  Чтобы снова принять исправленный origin/main, понадобится revert этого revert-коммита."
}

main() {
  preflight
  staging_check
  backup_db
  merge_origin
  log "docker compose build && up -d"
  log "ожидание /api/v1/health на ${NEW_HEAD:0:12} (до ${HEALTH_TIMEOUT} с)"
  if restart_stack && wait_healthy "$NEW_HEAD"; then
    log "деплой завершён: $(git_ rev-parse --short HEAD)"
  else
    rollback
  fi
}

main "$@"
