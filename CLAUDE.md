# elsync — правила для Claude Code и Antigravity IDE (V3)

> Ядро правил (инварианты V3, Queue Mode, QuickJS, 3-Tier RAG, Chat-First, UI-First, безопасность, запреты) — единый источник истины:
@.agents/rules/elsync-core.md

> Документация проекта (читать точечно нужный раздел, не целиком):
> - Спецификация V3 (контракты `INodeExecutionData`, узлы, Queue Mode, песочница, RAG, БД, API, UI): `docs/spec.md`
> - План рефакторинга V3 (тикеты `V3-00`…`V3-31`, ревизия Git, карта V2 → V3): `docs/v3-refactor-plan.md`
> - Архив V2 (спека, план `U01`–`U09`; операционные детали CLI/превью/deploy нормативны отсюда): `docs/archive/`

## Проект в одном абзаце
**elsync** — персональный домашний сервер с ядром в стиле n8n: сценарии-DAG (`Workflow`: `Triggers → Actions → Destinations`, батчи `INodeExecutionData[]`, Queue Mode main/worker, песочница QuickJS), Chat-First пульт управления (голос/текст, Read-Only Front-Agent), 3-уровневая память (Transit → Raw Archive → сжатый RAG в Qdrant), агентская кодогенерация в `git worktree` и парк устройств. Tenant по умолчанию — `owner`.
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

## Регламент работы (SDD + Audit-Verified Refactoring + UI-First)
1. **НЕ сносить рабочее ядро:** пройдены Фаза 1 (`T01`–`T10`), `P2`, `U01`–`U03`, LM Studio / Claude CLI на локальной модели; 500+ тестов. Рефакторинг V3 — эволюционный: переименования через `RENAME`-миграции и временные алиасы, криптография/OAuth/тесты сохраняются.
2. **Одна задача = одна ветка** `feat/v3-<phase>-<slug>` от свежего `main`. Перед правками — Reality Check читаемых файлов. Код к тикету Фазы N — только после утверждения плана (Фаза 0 утверждается пользователем фразой «Утверждаю, начинай Фазу 1»).
3. **UI-First:** каждый тикет — вертикальный срез с видимым результатом (`pnpm dev:ui` / `pnpm dev` на `127.0.0.1:4200`, серверное — через существующий экран или `/lab`); скриншоты `pnpm ui:snap` → `reports/ui/<ticket>/`; в отчёте строка «Что увидеть». (Скрипты `dev:ui` / `ui:snap` появляются в V3-01.)
4. **После каждого тикета** обязательно:
   `pnpm format && pnpm build && pnpm typecheck && pnpm test && pnpm lint && pnpm format:check` (и `pnpm test:int` / `pnpm test:e2e` / `pnpm test:e2e:full` при изменении БД/API/UI), затем save-point коммит (`feat(scope): V3-NN — ...`) и отметка `[x]` в `docs/v3-refactor-plan.md`.
5. Красный тест не «чинить» удалением или пропуском проверки без явного согласования. Миграции с пометкой 🔒 — накат только после подтверждения.

## Ключевые архитектурные правила V3 (кратко)
- **Словарь:** `Workflow` (Сценарий), `Node` (`TRIGGER | ACTION | DESTINATION`), `Action` = `Tool` вне графа, `Destination/Delivery` + `DeliveryReceipt`, данные — `INodeExecutionData[]`. Старые `Routine/Element/Source/Manipulator/Receiver/PipelineDataPayload` в новом коде запрещены (до V3-08 код ещё V2 — см. §0 `elsync-core.md`).
- **Мультитенантность:** `tenant_id = "owner"` + `namespace` везде; запросы без `tenantId` запрещены типами и рантаймом.
- **Queue Mode:** `ELSYNC_PROCESS_ROLE = all | main | worker`; main ставит задачи, worker исполняет (`workflow_runs`, `chat_realtime`, `ingestion_pipeline`, `rag_compaction`).
- **Action (Schema-First, «Одно ядро — тонкие адаптеры»):** одна реализация для graph/api/mcp; `exposure { asMcp, asApi, visibility, mcpToolName?, scopes }` — opt-in; никаких процессов/контейнеров на узел; пользовательский код — только QuickJS/WASM (≤ 128 МБ, ≤ 30 с); внешним MCP/API запрещены `file://` (только `artifactId`).
- **Пульт («Мозг» vs «Руки»):** главный экран — Chat-First пульт, строго Read-Only (`PROJECT | WORKFLOW | NODE`); холст — вторичный; изменения кода — только `agent_instructions` → `git worktree`.
- **3-Tier RAG:** Transit (отсев/дедуп/STT/OCR в RAM) → Raw Archive (PostgreSQL) → в Qdrant только сжатые сводки/факты/досье с `raw_entry_ids`; сырые реплики в Qdrant — никогда.
- **DB-First и 2 записи на сообщение:** `INSERT (QUEUED)` + Outbox в BullMQ (`chat_realtime` / `agent_worktree`) + один финальный `UPDATE (COMPLETED | FAILED)`. Стриминг текста — только через Socket.IO в RAM; логи worktree — на диске (`file://`, TTL 7–14 дней).
- **3-уровневое делегирование и бюджет токенов:** Tier 1 (Ollama) → Tier 2 (Flash/Haiku) → Tier 3 (Claude CLI / флагманы) с автоматической эскалацией; Sliding Window (`rollingSummary` + 6–10 реплик + топ-3 Qdrant + Prompt Caching); лимиты бюджетов (80% warning / 100% пауза или локальная модель).
- **Запрещённые технологии:** Supabase, Railway, GramJS (только `teleproto`), Gemini `generateContent` (только Interactions API).

## Формат отчёта
Компактно, без дампов кода. Итог: ветка + коммит, изменения (файл — суть), отклонения и причины, точные числа проверок/тестов.
