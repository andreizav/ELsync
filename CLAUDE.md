# elsync — правила для Claude Code

> Ядро правил (архитектура, безопасность, стиль, запреты) — единый источник истины для Claude и Antigravity:
@.agents/rules/elsync-core.md

> Спецификация контрактов, схем, API и тикетов: `docs/spec.md` (читать нужный раздел точечно, не целиком).

## Проект в одном абзаце
elsync — локальный серверный оркестратор рутин (N Sources → M Manipulators → K Receivers), ИИ-агентов и парка устройств.
Монорепо pnpm: `apps/web` (Angular 20+), `apps/server` (NestJS), `apps/ai-worker` (Python 3.12 FastAPI + Faster-Whisper),
`packages/shared` (контракты `@elsync/shared`). Инфраструктура: `docker/docker-compose.yml` (PostgreSQL+pgvector, Redis, Qdrant).

## Команды
| Задача | Команда |
|---|---|
| Установка | `pnpm install --frozen-lockfile` |
| Сборка всего | `pnpm build` |
| Типы | `pnpm typecheck` |
| Тесты | `pnpm test` (vitest для TS, pytest для ai-worker через `pnpm --filter ai-worker test`) |
| Интеграционные тесты | `pnpm test:int` — реальные PostgreSQL/Qdrant: `ELSYNC_TEST_DATABASE_URL`, `ELSYNC_TEST_QDRANT_URL`, `ELSYNC_TEST_QDRANT_API_KEY` (на Mac — стек `COMPOSE_PROJECT_NAME=elsync-dev`, порты 15432/16379/16333) |
| E2E-смоук web | `pnpm test:e2e` — Playwright (Chromium) на собранном web без бэкенда: REST и Socket.IO мокаются в `apps/web/e2e` |
| Полный e2e (T10) | `pnpm test:e2e:full` — Сценарии 1 и 4 + Чат: настоящий сервер и превью на стеке elsync-dev (`ELSYNC_TEST_DATABASE_URL`, `_REDIS_URL`, `_QDRANT_URL`), фейковый Claude CLI и Google Drive (`apps/server/test/e2e`) |
| Линт | `pnpm lint` |
| Инфраструктура dev | `docker compose --env-file .env -f docker/docker-compose.yml up -d postgres redis qdrant` (`.env` — `scripts/bootstrap.sh --only-env`) |
| Миграции | `pnpm --filter server prisma:migrate` (dev), `prisma migrate deploy` (prod) |
| Ротация мастер-ключа | `pnpm --filter server secrets:rotate [--tenant <id>]` (новый ключ + `ELSYNC_MASTER_KEY_VERSION=N+1`, старый — в `ELSYNC_MASTER_KEY_PREVIOUS`) |
| Dev-серверы | `pnpm dev` (server :3000, web :4200, ai-worker :8001) |

Команд, которых ещё нет в `package.json`, не выдумывать: сначала проверить `scripts`.

## Рабочий цикл тикета (обязательно)
1. Тикеты Фазы 1 — в `docs/spec.md` §16 с чекбоксами. Один тикет = одна ветка `feat/t<NN>-<slug>`.
2. Перед правками сверить реальную структуру (Reality Check), мелкие расхождения адаптировать молча.
3. После тикета: `pnpm build && pnpm typecheck && pnpm test` — все зелёные, затем коммит (save point) и `[x]` в spec.md.
4. Красный тест не «чинить» удалением/скипом теста без явного согласования.

## Git worktree (для разработки самой системы и для рутин)
- Рабочие деревья — только вне репозитория: `$ELSYNC_WORKTREES_DIR` (по умолчанию `../elsync-worktrees/<slug>`).
- Создание: `git worktree add -b feat/<kind>-<slug> <dir> main`; удаление: `git worktree remove <dir>` + `git branch -d` **только после** успешного мёржа.
- В worktree запрещены изменения `prisma/migrations/**`, `.env*`, `docker/**`, `scripts/deploy.sh` без явного подтверждения.

## Скиллы
- `.claude/skills/core/` — системные скиллы оркестрации и делегирования (Claude ↔ Gemini ↔ Ollama). Правятся только вручную/по тикету.
- `.claude/skills/routines/<slug>/SKILL.md` — генерируются сервером при публикации рутины. Руками не править: перегенерировать.

## Делегирование субагентам
- Claude делает сам: архитектуру, бизнес-логику, движок выполнения, auth/крипто/секреты, миграции, git-оркестрацию, интеграционные тесты.
- Можно делегировать (read-only, результат пишет Claude): сжатие логов, обзор структуры, черновики i18n/JSDoc/Zod из JSON,
  черновики юнит-тестов для чистых функций — по правилам из глобального `CLAUDE.md` (agy, plan-режим, анти-галлюцинации).
- Субагент никогда не получает значения секретов и содержимое `.env`.

## Формат отчёта
Компактно, без дампов кода. Итог: ветка+коммит, изменения (файл — суть), отклонения от промпта, статусы проверок.
