# syntax=docker/dockerfile:1
# elsync server — среда выполнения. Код не копируется в образ: репозиторий монтируется
# в /srv/elsync/repo, entrypoint ставит зависимости и собирает его при смене HEAD (§15.1).
ARG UV_VERSION=0.12.13
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM node:24-bookworm-slim

ARG PNPM_VERSION=12.4.1
ARG CLAUDE_CODE_VERSION=2.1.332
# UID/GID владельца репозитория на хосте: named volumes наследуют владельца каталогов образа.
ARG ELSYNC_UID=1000
ARG ELSYNC_GID=1000

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git openssh-client openssl tini \
  && rm -rf /var/lib/apt/lists/*

# pnpm — сборка монорепо; Claude CLI — агентские задачи (T08b). Автообновление CLI выключено:
# версия меняется только пересборкой образа.
RUN npm install -g "pnpm@${PNPM_VERSION}" "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
  && npm cache clean --force

# uv + Python 3.12 — чтобы `pnpm test` (pytest ai-worker) работал в гейтах и staging deploy.sh.
COPY --from=uv /uv /uvx /usr/local/bin/
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python
RUN uv python install 3.12 && chmod -R a+rX /opt/uv-python

RUN mkdir -p /srv/elsync/repo /srv/elsync/worktrees /srv/elsync/artifacts /srv/elsync/home \
    /srv/elsync/cache/pnpm-store /srv/elsync/cache/uv \
  && chown -R "${ELSYNC_UID}:${ELSYNC_GID}" /srv/elsync

COPY --chmod=0755 scripts/docker-entrypoint-server.sh /usr/local/bin/elsync-entrypoint

ENV HOME=/srv/elsync/home \
    CI=true \
    NG_CLI_ANALYTICS=false \
    DISABLE_AUTOUPDATER=1 \
    pnpm_config_store_dir=/srv/elsync/cache/pnpm-store \
    UV_CACHE_DIR=/srv/elsync/cache/uv \
    UV_PYTHON_DOWNLOADS=never

# Prisma CLI (migrate/seed в entrypoint): без телеметрии и проверки обновлений (checkpoint.prisma.io).
ENV CHECKPOINT_DISABLE=1

WORKDIR /srv/elsync/repo
EXPOSE 3000
ENTRYPOINT ["tini", "--", "elsync-entrypoint"]
CMD ["start"]
