# elsync — правила для Claude Code и Antigravity IDE (V2)

> Ядро правил (инварианты V2, безопасность, DB-First, 3-уровневое делегирование, запреты) — единый источник истины:
@.agents/rules/elsync-core.md

> Документация проекта (читать точечно нужный раздел, не целиком):
> - Спецификация контрактов, БД, API, очередей, MCP и UI: `docs/spec.md`
> - Аудит репозитория (Gap Analysis) и пофазный план эволюции (`U01`–`U09` + Фазы 2–4): `docs/upgrade-plan.md`

## Проект в одном абзаце
**elsync** — локальный серверный оркестратор рутин (`N Sources → M Manipulators → K Receivers`), контекстного Read-Only AI-чата, автономных агентских задач в `git worktree` и парка устройств.
Монорепо pnpm: `apps/web` (Angular 22 + Standalone/Signals + Tailwind + Material MDC + `@foblex/flow` + `@ngx-translate` RU/EN), `apps/server` (NestJS + Prisma/PostgreSQL + Redis/BullMQ + Socket.IO + Qdrant + AES-256-GCM + MCP-шлюз), `apps/ai-worker` (Python 3.12 FastAPI + Faster-Whisper STT + multilingual-e5-base ONNX), `packages/shared` (Zod + TypeScript `@elsync/shared`).

## Команды
| Задача | Команда |
|---|---|
| Установка | `pnpm install --frozen-lockfile` |
| Сборка всего | `pnpm build` (`@elsync/shared`, `apps/server`, `apps/web`) |
| Типы | `pnpm typecheck` (TS + `ngc` + `uv run --frozen mypy`) |
| Юнит-тесты | `pnpm test` (`vitest` в `shared`/`server`/`web`/корень + `pytest` в `ai-worker`) |
| Тесты ai-worker отдельно | `pnpm --filter ai-worker test` |
| Интеграционные тесты | `pnpm test:int` — реальные PostgreSQL/Redis/Qdrant (`ELSYNC_TEST_DATABASE_URL`, `ELSYNC_TEST_REDIS_URL`, `ELSYNC_TEST_QDRANT_URL`, `ELSYNC_TEST_QDRANT_API_KEY`; на Mac — стек `elsync-dev`, порты 15432/16379/16333) |
| E2E-смоук web | `pnpm test:e2e` — Playwright (Chromium) на собранном `apps/web` с моками в `apps/web/e2e` |
| Полный E2E (стек + сервер + превью) | `pnpm test:e2e:full` — реальный сервер и превью на стеке `elsync-dev` + фейковый Claude CLI/Drive (`apps/server/test/e2e`, `apps/web/e2e-full`) |
| Линт и формат | `pnpm lint` (ESLint + Ruff), `pnpm format` / `pnpm format:check` |
| Инфраструктура dev | `docker compose --env-file .env -f docker/docker-compose.yml up -d postgres redis qdrant` |
| Миграции | `pnpm --filter server prisma:migrate` (dev), `pnpm --filter server prisma:deploy` (prod) |
| Ротация мастер-ключа | `pnpm --filter server secrets:rotate [--tenant <id>]` |
| Dev-серверы | `pnpm dev` (`server` :3000, `web` :4200, `ai-worker` :8001) |

Команд, которых нет в `package.json`, не выдумывать: сначала проверять `scripts`.

## Регламент работы (Audit-First + Spec-Driven Migration)
1. **НЕ сносить существующее рабочее ядро:** в репозитории уже пройдена базовая Фаза 1 (`T01`–`T10`) и начата Фаза 2 (`P2`), работают 500+ тестов. Каждый новый тикет (`U01`–`U09` в `docs/upgrade-plan.md`) расширяет базу аддитивно, сохраняя существующие зелёные тесты.
2. **Одна задача = одна ветка** `feat/u<NN>-<slug>` от свежего `main`. Перед правками — Reality Check читаемых файлов.
3. **После каждого тикета** обязательно:
   `pnpm format && pnpm build && pnpm typecheck && pnpm test && pnpm lint && pnpm format:check` (и `pnpm test:int` / `pnpm test:e2e` / `pnpm test:e2e:full` при изменении БД/API/UI), затем save-point коммит (`feat(scope): U<NN> — ...`) и отметка `[x]` в `docs/upgrade-plan.md` / `docs/spec.md`.
4. Красный тест не «чинить» удалением или пропуском проверки без явного согласования.

## Ключевые архитектурные правила V2 (кратко)
- **Манипуляторы:** паттерн «Одно ядро — тонкие адаптеры» — никаких отдельных процессов/контейнеров на манипулятор; Schema-First (`slug`, `version`, `inputSchema`, `configSchema`, `outputSchema`, `uiSchema`, `executionModel`, opt-in `exposure`); внешним MCP/API запрещены сырые `file://` пути (только `artifactId` через `/api/v1/artifacts/upload`).
- **Чат («Мозг» vs «Руки»):** главный чат строго Read-Only (`PROJECT | ROUTINE | ELEMENT`); изменения кода/файлов — только через `agent_instructions` в изолированном `git worktree`.
- **DB-First и 2 записи на сообщение:** `INSERT (QUEUED)` + Outbox в BullMQ (`chat_realtime` / `agent_worktree`) + один финальный `UPDATE (COMPLETED | FAILED)`. Стриминг текста — только через Socket.IO в RAM; логи worktree — на диске (`file://`, TTL 7–14 дней).
- **3-уровневое делегирование и бюджет токенов:** Tier 1 (Ollama) → Tier 2 (Flash/Haiku) → Tier 3 (Claude CLI / флагманы) с автоматической эскалацией; Sliding Window (`rollingSummary` + 6–10 реплик + топ-3 Qdrant + Prompt Caching); лимиты бюджетов (80% warning / 100% пауза или локальная модель).
- **Запрещённые технологии:** Supabase, Railway, GramJS (только `teleproto`), Gemini `generateContent` (только Interactions API).

## Формат отчёта
Компактно, без дампов кода. Итог: ветка + коммит, изменения (файл — суть), отклонения и причины, точные числа проверок/тестов.
