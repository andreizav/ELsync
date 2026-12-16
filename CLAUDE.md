# elsync — правила для Claude Code и Antigravity IDE (V3)

> Ядро правил (инварианты V3, Queue Mode, QuickJS, 3-Tier RAG, Chat-First, UI-First, безопасность, запреты) — единый источник истины:
@.agents/rules/elsync-core.md

> Подробные правила по задаче (читать при необходимости): `.agents/rules/elsync-architecture.md`, `.agents/rules/elsync-agents.md`, `.agents/rules/elsync-conventions.md`.

> Документация проекта (читать точечно нужный раздел через `rg -n`, не целиком; активный тикет — в `.ai/tasks.md`; логи — только `tail -n 50` / `rg -n "ERROR"`, dev-серверы — `pnpm dev:bg` / `dev:stop` / `dev:status` (`scripts/dev.sh`), логи в `/tmp/elsync-*.log`):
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
| Полный тихий гейт | `pnpm gate` (`--int`, `--e2e`, `--e2e-full`, `--ci`) → лог `/tmp/elsync-gate.log` |
| Статический сторож / тикет | `pnpm guard`, `pnpm guard:fat`, `pnpm ticket V3-NN` |
| Сборка / типы / тесты | `pnpm build`, `pnpm typecheck`, `pnpm test` (итеративно — один spec: `pnpm --filter <pkg> test -- <file>`) |
| Тесты ai-worker отдельно | `pnpm --filter ai-worker test` |
| Интеграционные тесты | `pnpm test:int` — реальные PostgreSQL/Redis/Qdrant (`ELSYNC_TEST_*`; стек `elsync-dev`, порты 15432/16379/16333) |
| E2E web | `pnpm test:e2e` (моки) / `pnpm test:e2e:full` (реальный стек + превью) |
| Линт и формат | `pnpm lint`, `pnpm lint:sh`, `pnpm format` / `pnpm format:check` |
| Инфраструктура dev | `docker compose --env-file .env -f docker/docker-compose.yml up -d postgres redis qdrant` |
| Миграции / секреты | `pnpm --filter server prisma:migrate` (`prisma:deploy`), `pnpm --filter server secrets:rotate` |
| Dev-серверы | `pnpm dev:bg` / `pnpm dev:status` / `pnpm dev:stop` (`scripts/dev.sh`) |

Команд, которых нет в `package.json`, не выдумывать: сначала проверять `scripts`. Для прогона тяжёлых проверок в изолированном контексте доступен субагент `.claude/agents/gate-bot.md`.

## Регламент работы (SDD + Audit-Verified Refactoring + UI-First)
1. **НЕ сносить рабочее ядро:** рефакторинг V3 — эволюционный (`RENAME`-миграции и временные алиасы, криптография/OAuth/тесты сохраняются).
2. **Одна задача = одна ветка** `feat/v3-<phase>-<slug>` от свежего `main` (`pnpm ticket V3-NN` для загрузки среза задачи).
3. **UI-First:** видимый результат (`pnpm dev:ui` / `pnpm dev` на `127.0.0.1:4200` или `/lab`); скриншоты `pnpm ui:snap` → `reports/ui/<ticket>/`; в отчёте строка «Что увидеть».
4. **После каждого тикета/задачи:** зелёный `pnpm gate` (+ `--int` / `--e2e` при изменении БД/API/UI), коммит `feat(scope): V3-NN — ...`, отметка `[x]` в `docs/v3-refactor-plan.md` и **автоматический локальный `git merge --no-ff` в `main` без подтверждения** (`git push`, `--force`, удаление веток — только по подтверждению).
5. Красный тест не «чинить» удалением проверки. Миграции с 🔒 — только после подтверждения.

## Формат отчёта
Компактно, без дампов кода. Итог: ветка + коммит, изменения (файл — суть), отклонения и причины, точные числа проверок/тестов.

## Shared Constitution & Queue Bridge (Servel Standard)
- Read `AGENTS.md` for shared constraints (`Zero-Seed`, `Action-First`, Smoke-Only UI, peer-to-peer handoff, routing matrix, mandatory worker availability banner).
- **Queue (`next` / `/run-task` / `/auto-task [M]`):** check `scripts/drive-relay.sh poll` (exit `3` → safe fallback without Drive, report `Drive: skipped (<reason>)`), then `gh issue list --repo andreizav/ELsync --label ready --state open` → Drive `projects/elsync/inbox/` (`18fsY3VNU47FpyCokQaI_sbM1PRiRlKZp`, atomic `claim` → `done`) → `HANDOFF.md` / `SPEC.md`.
- After each verified ticket: update `HANDOFF.md` (≤ 40 lines), make an atomic commit (`Closes #<id>` for Issues), merge/push `origin/main`, move Drive task to `done/` + sync `HANDOFF.md` in place (`scripts/drive-relay.sh push HANDOFF.md`, no duplicates; or report `Drive: skipped (<reason>)`), and include `Workers: Claude=<...> · Local=<...>` in `HANDOFF REPORT`.
