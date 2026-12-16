#!/usr/bin/env bash
# Intel NUC PostgreSQL isolation bootstrap (Zero-Seed):
#   - Project DB:        elsync_db (role: elsync_role, isolated from PUBLIC and other projects)
#   - Shared Infra DB:   platform_shared (role: platform_shared_role, global registries/metrics)
#
# Usage:
#   ELSYNC_DB_PASSWORD=... PLATFORM_SHARED_DB_PASSWORD=... scripts/init-nuc-db.sh [--dry-run] [--migrate]
#
# Never hardcode passwords in this script or in Git. Pass them via environment or .env on the NUC.
set -euo pipefail

DRY_RUN=0
RUN_MIGRATE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --migrate) RUN_MIGRATE=1 ;;
    -h|--help)
      echo "Usage: ELSYNC_DB_PASSWORD=... PLATFORM_SHARED_DB_PASSWORD=... $0 [--dry-run] [--migrate]"
      exit 0
      ;;
    *)
      echo "init-nuc-db: unknown argument: $arg" >&2
      exit 64
      ;;
  esac
done

PG_HOST="${POSTGRES_HOST:-127.0.0.1}"
PG_PORT="${POSTGRES_PORT:-5432}"
PG_ADMIN_USER="${POSTGRES_ADMIN_USER:-postgres}"

ELSYNC_DB="${ELSYNC_DB_NAME:-elsync_db}"
ELSYNC_ROLE="${ELSYNC_DB_ROLE:-elsync_role}"
SHARED_DB="${PLATFORM_SHARED_DB_NAME:-platform_shared}"
SHARED_ROLE="${PLATFORM_SHARED_DB_ROLE:-platform_shared_role}"

# Validate safe SQL identifiers (lowercase letters, digits, underscores)
for ident in "$ELSYNC_DB" "$ELSYNC_ROLE" "$SHARED_DB" "$SHARED_ROLE"; do
  if ! [[ "$ident" =~ ^[a-z][a-z0-9_]{1,62}$ ]]; then
    echo "init-nuc-db: invalid SQL identifier: $ident" >&2
    exit 64
  fi
done

if [[ "$DRY_RUN" -eq 0 ]]; then
  if [[ -z "${ELSYNC_DB_PASSWORD:-}" || -z "${PLATFORM_SHARED_DB_PASSWORD:-}" ]]; then
    echo "init-nuc-db: ELSYNC_DB_PASSWORD and PLATFORM_SHARED_DB_PASSWORD must be set (Zero-Seed)." >&2
    exit 2
  fi
fi

ELSYNC_PW_ESCAPED="${ELSYNC_DB_PASSWORD:-<ELSYNC_DB_PASSWORD>}"
SHARED_PW_ESCAPED="${PLATFORM_SHARED_DB_PASSWORD:-<PLATFORM_SHARED_DB_PASSWORD>}"
ELSYNC_PW_ESCAPED="${ELSYNC_PW_ESCAPED//\'/\'\'}"
SHARED_PW_ESCAPED="${SHARED_PW_ESCAPED//\'/\'\'}"

read -r -d '' SQL_BOOTSTRAP <<EOF || true
-- 1. Isolated roles (Zero-Seed: passwords injected at runtime)
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ELSYNC_ROLE}') THEN
    CREATE ROLE ${ELSYNC_ROLE} LOGIN PASSWORD '${ELSYNC_PW_ESCAPED}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${SHARED_ROLE}') THEN
    CREATE ROLE ${SHARED_ROLE} LOGIN PASSWORD '${SHARED_PW_ESCAPED}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
\$\$;

-- 2. Isolated project DB (${ELSYNC_DB}) & shared infrastructure DB (${SHARED_DB})
SELECT 'CREATE DATABASE ${ELSYNC_DB} OWNER ${ELSYNC_ROLE}'
  WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${ELSYNC_DB}')\gexec
SELECT 'CREATE DATABASE ${SHARED_DB} OWNER ${SHARED_ROLE}'
  WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${SHARED_DB}')\gexec

-- 3. Strict cross-database isolation (revoke PUBLIC connect/create)
REVOKE ALL ON DATABASE ${ELSYNC_DB} FROM PUBLIC;
GRANT ALL PRIVILEGES ON DATABASE ${ELSYNC_DB} TO ${ELSYNC_ROLE};

REVOKE ALL ON DATABASE ${SHARED_DB} FROM PUBLIC;
GRANT ALL PRIVILEGES ON DATABASE ${SHARED_DB} TO ${SHARED_ROLE};
EOF

if [[ "$DRY_RUN" -eq 1 ]]; then
  printf '%s\n' "$SQL_BOOTSTRAP"
  echo "-- Healthcheck target: pg_isready -h ${PG_HOST} -p ${PG_PORT}"
  exit 0
fi

if ! command -v pg_isready >/dev/null 2>&1 || ! command -v psql >/dev/null 2>&1; then
  echo "init-nuc-db: psql and pg_isready are required on the NUC host." >&2
  exit 3
fi

pg_isready -h "$PG_HOST" -p "$PG_PORT" -U "$PG_ADMIN_USER"
printf '%s\n' "$SQL_BOOTSTRAP" | psql -v ON_ERROR_STOP=1 -h "$PG_HOST" -p "$PG_PORT" -U "$PG_ADMIN_USER" -d postgres

if [[ "$RUN_MIGRATE" -eq 1 ]]; then
  pnpm --filter server prisma:deploy
fi

echo "init-nuc-db: OK (${ELSYNC_DB} / ${SHARED_DB} isolated on ${PG_HOST}:${PG_PORT})"
