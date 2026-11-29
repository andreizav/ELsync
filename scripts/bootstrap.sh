#!/usr/bin/env bash
# elsync — первичная установка на Linux-сервер (§15.2). Приоритет — Debian/Ubuntu
# (дистрибутив определяется по /etc/os-release, включая производные через ID_LIKE).
#
# Рекомендуемый путь (сначала прочитайте этот скрипт):
#   git clone https://github.com/<owner>/elsync.git /opt/elsync
#   sudo /opt/elsync/scripts/bootstrap.sh
# Вариант curl | bash:
#   curl -fsSL https://raw.githubusercontent.com/<owner>/elsync/main/scripts/bootstrap.sh \
#     | sudo ELSYNC_REPO_URL=https://github.com/<owner>/elsync.git bash
#
# Флаги:
#   -y, --yes    без вопросов: значения из переменных окружения или по умолчанию
#   --only-env   только создать/дополнить .env и папку файлов (годится и для macOS-разработки)
#   --no-start   всё, кроме сборки и запуска docker compose
# Переменные окружения:
#   ELSYNC_FS_ROOTS        папка для local.folder.* (по умолчанию /srv/elsync/files)
#   ELSYNC_UID/ELSYNC_GID  от кого работает server (по умолчанию — владелец каталога репозитория)
#   ELSYNC_INSTALL_DIR     куда клонировать в режиме curl | bash (по умолчанию /opt/elsync)
#   ELSYNC_REPO_URL        git-URL репозитория для режима curl | bash
#   ELSYNC_HEALTH_TIMEOUT  ожидание /api/v1/health, секунд (по умолчанию 300)
#
# Идемпотентен: существующий .env не перезаписывается — дописываются только отсутствующие ключи.
# Скрипт совместим с bash 3.2 в режиме --only-env (macOS).
set -euo pipefail

ASSUME_YES=0
ONLY_ENV=0
NO_START=0
HEALTH_TIMEOUT="${ELSYNC_HEALTH_TIMEOUT:-300}"
INSTALL_DIR="${ELSYNC_INSTALL_DIR:-/opt/elsync}"

ROOT=""
ENV_FILE=""
OWNER_UID=""
OWNER_GID=""
FS_ROOT=""
OS_FAMILY="other"
DOCKER_REPO=""
DOCKER_SUITE=""
DOCKER_SUDO=0

# Порядок ключей в генерируемом .env. Значения секретов генерируются локально через openssl.
ENV_KEYS="POSTGRES_PASSWORD REDIS_PASSWORD QDRANT_API_KEY AI_WORKER_TOKEN ELSYNC_MASTER_KEY ELSYNC_UID ELSYNC_GID ELSYNC_REPO_DIR ELSYNC_FS_ROOTS ELSYNC_BIND_HOST"

log() { printf '[elsync] %s\n' "$*" >&2; }
warn() { printf '[elsync] WARN: %s\n' "$*" >&2; }
die() {
  printf '[elsync] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat >&2 <<'EOF'
Usage: scripts/bootstrap.sh [--yes] [--only-env] [--no-start]
  -y, --yes    без вопросов (значения из окружения или по умолчанию)
  --only-env   только .env и папка файлов (без установки пакетов и запуска)
  --no-start   без docker compose build/up
EOF
}

parse_args() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      -y | --yes) ASSUME_YES=1 ;;
      --only-env) ONLY_ENV=1 ;;
      --no-start) NO_START=1 ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        usage
        die "неизвестный аргумент: $arg"
        ;;
    esac
  done
}

is_root() { [[ "$(id -u)" -eq 0 ]]; }

as_root() {
  if is_root; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    die "нужны права root для: $* — запустите скрипт через sudo"
  fi
}

# Вопрос с ответом по умолчанию; работает и при `curl | bash` (читает из /dev/tty).
ask() {
  local prompt="$1" def="$2" answer=""
  if ((ASSUME_YES)); then
    printf '%s' "$def"
    return 0
  fi
  if [[ -t 0 ]]; then
    read -r -p "$prompt [$def]: " answer || answer=""
  elif (exec 3</dev/tty) 2>/dev/null; then
    read -r -p "$prompt [$def]: " answer </dev/tty || answer=""
  fi
  printf '%s' "${answer:-$def}"
}

resolve_root() {
  local src="${BASH_SOURCE[0]:-}" dir
  if [[ -n "$src" && -f "$src" ]]; then
    dir="$(cd "$(dirname "$src")/.." && pwd -P)"
    if [[ -f "$dir/docker/docker-compose.yml" ]]; then
      ROOT="$dir"
      ENV_FILE="$ROOT/.env"
    fi
  fi
}

# ---------------------------------------------------------------- платформа и пакеты

check_platform() {
  [[ "$(uname -s)" == "Linux" ]] || die "bootstrap.sh рассчитан на Linux-сервер (для разработки на macOS: --only-env)"
  case "$(uname -m)" in
    x86_64 | amd64 | aarch64 | arm64) ;;
    *) die "архитектура $(uname -m) не поддерживается (нужны x86_64 или arm64)" ;;
  esac
  [[ -r /etc/os-release ]] || die "/etc/os-release не найден — не удалось определить дистрибутив"

  # shellcheck source=/dev/null
  . /etc/os-release
  local ids=" ${ID:-} ${ID_LIKE:-} "
  if [[ "$ids" == *" ubuntu "* ]]; then
    OS_FAMILY="ubuntu"
    DOCKER_REPO="ubuntu"
    DOCKER_SUITE="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
  elif [[ "$ids" == *" debian "* ]]; then
    OS_FAMILY="debian"
    DOCKER_REPO="debian"
    DOCKER_SUITE="${VERSION_CODENAME:-}"
  else
    OS_FAMILY="other"
  fi
  log "система: ${PRETTY_NAME:-${ID:-unknown}} ($(uname -m)), семейство: $OS_FAMILY"
}

apt_install() {
  as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
}

ensure_base_tools() {
  local tool missing=""
  for tool in git curl openssl; do
    command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
  done
  [[ -n "$missing" ]] || return 0
  case "$OS_FAMILY" in
    debian | ubuntu)
      log "установка пакетов:$missing"
      as_root apt-get update -qq
      # shellcheck disable=SC2086 # список пакетов разбивается намеренно
      apt_install ca-certificates $missing
      ;;
    *) die "не найдены:$missing — установите их вручную" ;;
  esac
}

install_docker_apt() {
  [[ -n "$DOCKER_SUITE" ]] || die "не удалось определить кодовое имя дистрибутива (VERSION_CODENAME)"
  log "установка Docker Engine + compose plugin из download.docker.com ($DOCKER_REPO $DOCKER_SUITE)"
  as_root apt-get update -qq
  apt_install ca-certificates curl
  as_root install -m 0755 -d /etc/apt/keyrings
  as_root curl -fsSL "https://download.docker.com/linux/$DOCKER_REPO/gpg" -o /etc/apt/keyrings/docker.asc
  as_root chmod a+r /etc/apt/keyrings/docker.asc
  printf 'Types: deb\nURIs: https://download.docker.com/linux/%s\nSuites: %s\nComponents: stable\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/docker.asc\n' \
    "$DOCKER_REPO" "$DOCKER_SUITE" "$(dpkg --print-architecture)" |
    as_root tee /etc/apt/sources.list.d/docker.sources >/dev/null
  as_root apt-get update -qq
  apt_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
}

ensure_docker() {
  if command -v docker >/dev/null 2>&1; then
    docker compose version >/dev/null 2>&1 ||
      die "Docker найден, но нет compose plugin: установите docker-compose-plugin (репозиторий Docker) или docker-compose-v2"
    log "Docker уже установлен: $(docker --version)"
  else
    case "$OS_FAMILY" in
      debian | ubuntu) install_docker_apt ;;
      *) die "автоустановка Docker поддерживается для Debian/Ubuntu; установите Docker Engine + compose plugin вручную: https://docs.docker.com/engine/install/" ;;
    esac
  fi

  if [[ -d /run/systemd/system ]] && ! as_root docker info >/dev/null 2>&1; then
    as_root systemctl enable --now docker
  fi
  if docker info >/dev/null 2>&1; then
    DOCKER_SUDO=0
  elif as_root docker info >/dev/null 2>&1; then
    DOCKER_SUDO=1
  else
    die "Docker daemon недоступен"
  fi
}

docker_cmd() {
  if ((DOCKER_SUDO)); then as_root docker "$@"; else docker "$@"; fi
}

compose() {
  docker_cmd compose --env-file "$ENV_FILE" -f "$ROOT/docker/docker-compose.yml" "$@"
}

# up -d ждёт healthy зависимостей; при crash loop server это ожидание не кончается само.
compose_up() {
  if ((DOCKER_SUDO)); then
    as_root timeout "$HEALTH_TIMEOUT" docker compose --env-file "$ENV_FILE" -f "$ROOT/docker/docker-compose.yml" up -d
  else
    timeout "$HEALTH_TIMEOUT" docker compose --env-file "$ENV_FILE" -f "$ROOT/docker/docker-compose.yml" up -d
  fi
}

# ---------------------------------------------------------------- curl | bash

clone_and_reexec() {
  [[ -n "${ELSYNC_REPO_URL:-}" ]] ||
    die "скрипт запущен вне репозитория: укажите ELSYNC_REPO_URL=https://github.com/<owner>/elsync.git или склонируйте репозиторий и запустите scripts/bootstrap.sh"
  if [[ -f "$INSTALL_DIR/scripts/bootstrap.sh" ]]; then
    log "репозиторий уже есть в $INSTALL_DIR"
  else
    log "git clone $ELSYNC_REPO_URL → $INSTALL_DIR"
    as_root mkdir -p "$(dirname "$INSTALL_DIR")"
    as_root git clone "$ELSYNC_REPO_URL" "$INSTALL_DIR"
    # Владелец клона — пользователь, запустивший sudo: от него работает контейнер server.
    local uid gid
    if is_root; then
      uid="${SUDO_UID:-0}"
      gid="${SUDO_GID:-0}"
    else
      uid="$(id -u)"
      gid="$(id -g)"
    fi
    if [[ "$uid" != "0" ]]; then as_root chown -R "$uid:$gid" "$INSTALL_DIR"; fi
  fi
  exec bash "$INSTALL_DIR/scripts/bootstrap.sh" "$@"
}

# ---------------------------------------------------------------- .env

env_has() {
  [[ -f "$ENV_FILE" ]] && grep -Eq "^[[:space:]]*(export[[:space:]]+)?$1=" "$ENV_FILE"
}

# Значение несекретного ключа из .env (последнее вхождение, без кавычек).
env_get() {
  [[ -f "$ENV_FILE" ]] || return 0
  { grep -E "^[[:space:]]*(export[[:space:]]+)?$1=" "$ENV_FILE" || true; } |
    tail -n 1 | sed -E "s/^[^=]*=//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}

value_for() {
  case "$1" in
    POSTGRES_PASSWORD | REDIS_PASSWORD | QDRANT_API_KEY | AI_WORKER_TOKEN) openssl rand -hex 32 ;;
    ELSYNC_MASTER_KEY) openssl rand -base64 32 ;;
    ELSYNC_UID) printf '%s\n' "$OWNER_UID" ;;
    ELSYNC_GID) printf '%s\n' "$OWNER_GID" ;;
    ELSYNC_REPO_DIR) printf '%s\n' "$ROOT" ;;
    ELSYNC_FS_ROOTS) printf '%s\n' "$FS_ROOT" ;;
    ELSYNC_BIND_HOST) printf '127.0.0.1\n' ;;
    *) die "нет генератора для $1" ;;
  esac
}

# GNU stat (Linux) или BSD stat (macOS).
stat_fmt() { stat -c "$1" "$3" 2>/dev/null || stat -f "$2" "$3"; }

detect_owner() {
  # Владелец каталога репозитория: от его UID/GID работает контейнер server.
  OWNER_UID="${ELSYNC_UID:-$(stat_fmt %u %u "$ROOT")}"
  OWNER_GID="${ELSYNC_GID:-$(stat_fmt %g %g "$ROOT")}"
  case "$OWNER_UID$OWNER_GID" in
    *[!0-9]*) die "ELSYNC_UID/ELSYNC_GID должны быть числами" ;;
  esac
  if [[ "$OWNER_UID" == "0" ]]; then
    warn "репозиторий принадлежит root — сервер будет работать от root. Рекомендуется: sudo chown -R <user>: $ROOT и повторить bootstrap.sh"
  fi
}

choose_fs_root() {
  if env_has ELSYNC_FS_ROOTS; then
    FS_ROOT="$(env_get ELSYNC_FS_ROOTS)"
  else
    local def="/srv/elsync/files"
    if [[ "$(uname -s)" == "Darwin" ]]; then def="$(dirname "$ROOT")/elsync-files"; fi
    if [[ -n "${ELSYNC_FS_ROOTS:-}" ]]; then
      FS_ROOT="$ELSYNC_FS_ROOTS"
    else
      FS_ROOT="$(ask "Папка на сервере для элементов local.folder.* (ELSYNC_FS_ROOTS)" "$def")"
    fi
  fi
  case "$FS_ROOT" in
    /*) ;;
    *) die "ELSYNC_FS_ROOTS должен быть абсолютным путём: $FS_ROOT" ;;
  esac
  case "$FS_ROOT" in
    *[[:space:]:]*) die "ELSYNC_FS_ROOTS не должен содержать пробелы и ':' (разделитель томов docker): $FS_ROOT" ;;
  esac
}

ensure_fs_root_dir() {
  if [[ -d "$FS_ROOT" ]]; then return 0; fi
  log "создаю папку файлов $FS_ROOT"
  if ! mkdir -p "$FS_ROOT" 2>/dev/null; then as_root mkdir -p "$FS_ROOT"; fi
  if is_root && [[ "$OWNER_UID" != "0" ]]; then chown "$OWNER_UID:$OWNER_GID" "$FS_ROOT"; fi
}

write_new_env() {
  local tmp key
  tmp="$(mktemp "$ROOT/.env.tmp.XXXXXX")"
  {
    printf '# elsync — сгенерировано scripts/bootstrap.sh %s. НЕ КОММИТИТЬ.\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '# Потеря ELSYNC_MASTER_KEY = потеря всех секретов: сохраните его в менеджер паролей.\n\n'
    for key in $ENV_KEYS; do
      printf '%s=%s\n' "$key" "$(value_for "$key")"
    done
    printf '\n# Хост-порты (IP привязки баз и API всегда 127.0.0.1). Раскомментируйте, если порт занят:\n'
    printf '# POSTGRES_PORT=5432\n# REDIS_PORT=6379\n# QDRANT_PORT=6333\n# SERVER_PORT=3000\n# WEB_PORT=8080\n'
  } >"$tmp"
  chmod 600 "$tmp"
  # ln не перезаписывает существующий файл: если .env появился параллельно — ничего не трогаем.
  if ! ln "$tmp" "$ENV_FILE" 2>/dev/null; then
    rm -f "$tmp"
    die "$ENV_FILE появился во время генерации — запустите скрипт ещё раз"
  fi
  rm -f "$tmp"
  log "создан $ENV_FILE (chmod 600)"
}

append_missing_env() {
  local key added=""
  for key in $ENV_KEYS; do
    env_has "$key" && continue
    if [[ -z "$added" ]]; then
      printf '\n# Добавлено scripts/bootstrap.sh %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >>"$ENV_FILE"
    fi
    printf '%s=%s\n' "$key" "$(value_for "$key")" >>"$ENV_FILE"
    added="$added $key"
  done
  if [[ -n "$added" ]]; then
    log "$ENV_FILE дополнен ключами:$added (существующие значения не тронуты)"
  else
    log "$ENV_FILE уже содержит все ключи — не изменён"
  fi
}

setup_env() {
  detect_owner
  choose_fs_root
  if [[ -f "$ENV_FILE" ]]; then
    append_missing_env
  else
    write_new_env
  fi
  if [[ "$(stat_fmt %a %Lp "$ENV_FILE")" != "600" ]]; then
    warn "$ENV_FILE был доступен не только владельцу — выставляю chmod 600"
    chmod 600 "$ENV_FILE"
  fi
  if is_root && [[ "$OWNER_UID" != "0" ]]; then chown "$OWNER_UID:$OWNER_GID" "$ENV_FILE"; fi
  ensure_fs_root_dir
}

# ---------------------------------------------------------------- запуск

# Формат: "<RestartCount> <health или state>".
CONTAINER_STATE_FMT='{{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}'

wait_server_healthy() {
  local cid status="" restarts=0 first="" deadline=$((SECONDS + HEALTH_TIMEOUT))
  cid="$(compose ps -q server)"
  [[ -n "$cid" ]] || die "контейнер server не запущен"
  log "ожидание /api/v1/health (до ${HEALTH_TIMEOUT} с)"
  while ((SECONDS < deadline)); do
    read -r restarts status <<<"$(docker_cmd inspect -f "$CONTAINER_STATE_FMT" "$cid" 2>/dev/null || echo "0 unknown")"
    if [[ -z "$first" ]]; then first="$restarts"; fi
    case "$status" in
      healthy)
        log "server: healthy"
        return 0
        ;;
      unhealthy | exited | dead) break ;;
    esac
    # restart: unless-stopped перезапускает упавший процесс — не ждём весь таймаут.
    if ((restarts - first >= 3)); then
      status="crash loop (перезапусков: $((restarts - first)))"
      break
    fi
    sleep 3
  done
  compose logs --tail 100 server >&2 || true
  die "server не стал healthy за ${HEALTH_TIMEOUT} с (статус: ${status:-unknown})"
}

start_stack() {
  log "сборка образов (docker compose build)"
  compose build
  log "подготовка кода: pnpm install + pnpm build в контейнере server (первый раз — несколько минут)"
  compose run --rm --no-deps server prepare
  log "запуск (docker compose up -d)"
  # Провал up -d (например, server не стал healthy) разбирает wait_server_healthy — с логами.
  compose_up || warn "docker compose up -d завершился с ошибкой"
  wait_server_healthy
}

print_summary() {
  local web_port server_port bind_host health
  web_port="$(env_get WEB_PORT)"
  web_port="${web_port:-8080}"
  server_port="$(env_get SERVER_PORT)"
  server_port="${server_port:-3000}"
  bind_host="$(env_get ELSYNC_BIND_HOST)"
  bind_host="${bind_host:-127.0.0.1}"
  health="$(curl -fsS --max-time 5 "http://127.0.0.1:${server_port}/api/v1/health" 2>/dev/null || true)"
  if [[ -n "$health" ]]; then log "health: $health"; fi
  if [[ "$bind_host" != "127.0.0.1" ]]; then
    warn "ELSYNC_BIND_HOST=$bind_host: UI доступен не только локально, а логин в Фазе 1 выключен"
  fi
  cat >&2 <<EOF

elsync запущен.
  UI на самом сервере:     http://127.0.0.1:${web_port}
  Удалённо через Tailscale: sudo tailscale serve --bg http://127.0.0.1:${web_port}
                            → https://<host>.<tailnet>.ts.net
  Резерв — SSH-туннель:     ssh -N -L ${web_port}:127.0.0.1:${web_port} <user>@<server>
                            → http://127.0.0.1:${web_port} на своей машине

ВАЖНО: сохраните ELSYNC_MASTER_KEY из ${ENV_FILE} в менеджер паролей
(sudo grep ELSYNC_MASTER_KEY ${ENV_FILE}). Потеря ключа = потеря всех секретов.
EOF
}

main() {
  parse_args "$@"
  resolve_root

  if ((ONLY_ENV)); then
    [[ -n "$ROOT" ]] || die "--only-env запускается из клона репозитория"
    command -v openssl >/dev/null 2>&1 || die "нужен openssl"
    setup_env
    log "готово (--only-env)"
    return 0
  fi

  check_platform
  ensure_base_tools
  if [[ -z "$ROOT" ]]; then clone_and_reexec "$@"; fi
  ensure_docker
  setup_env
  if ((NO_START)); then
    log "готово (--no-start): запуск — docker compose --env-file .env -f docker/docker-compose.yml up -d"
    return 0
  fi
  start_stack
  print_summary
}

main "$@"
