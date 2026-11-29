# syntax=docker/dockerfile:1
# elsync ai-worker (Python 3.12, FastAPI). По умолчанию CPU-образ;
# GPU — через docker/docker-compose.gpu.yml (BASE_IMAGE с CUDA).
ARG UV_VERSION=0.12.13
ARG BASE_IMAGE=python:3.12-slim-bookworm
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM ${BASE_IMAGE}

COPY --from=uv /uv /uvx /usr/local/bin/

# В CUDA-образе нет Python 3.12 — uv поставит его сам в общедоступный каталог.
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python \
    UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY apps/ai-worker/pyproject.toml apps/ai-worker/uv.lock apps/ai-worker/.python-version ./
RUN uv sync --frozen --no-dev --no-install-project && chmod -R a+rX /opt

COPY apps/ai-worker/app ./app

RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin worker \
  && mkdir -p /models \
  && chown worker /models

USER worker
ENV PATH=/opt/venv/bin:$PATH \
    HF_HOME=/models
EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001", "--no-server-header"]
