---
trigger: always_on
description: Ядро правил elsync (V2) — архитектурные инварианты, безопасность, DB-First чат, 3-уровневое делегирование, MCP Schema-First, стиль и запреты. Обязательно для всех агентов (Claude, Antigravity, Gemini, Ollama).
---

# elsync — ядро правил (elsync-core, V2)

Нарушение правил из разделов «Инварианты» и «Безопасность» = блокер ревью, независимо от того, проходят ли тесты.

## 1. Архитектурные инварианты
1. **Граф рутины:** `N Sources → M Manipulators → K Receivers`; последовательные цепочки и параллельные ветки, без циклов (DAG, строгая проверка при запуске/публикации; в `DRAFT` допустима пошаговая сборка на холсте).
2. **Изоляция пайплайнов:** каждый узел (`NodeInstance`) принадлежит ровно одной версии одной рутины. Элемент каталога (`ElementDefinition`) — это шаблон/код; одинаковое имя в двух рутинах = два независимых `NodeInstance` со своими настройками, связями, состоянием, промптами и контекстом. Общего мутабельного состояния между рутинами нет. Каждая рутина имеет `enabled` (вкл/выкл), клонирование, режим `auto | step_confirm` и приоритет.
3. **Единый конверт:** узлы обмениваются только `PipelineDataPayload` из `@elsync/shared`. Тяжёлые данные (> 256 КБ или бинарь) — только ссылкой `file://` в `ELSYNC_ARTIFACTS_DIR`, не в RAM/JSON/Redis. На узле настраивается `contextMode: result_only | full_history`; на приёмнике — `preserveIncomingKind: boolean`.
4. **OriginContext обязателен:** у каждого payload, запуска, алерта и записи в Qdrant есть `tenantId`, `namespace`, `runId`; `deviceId`/`accountId` — когда применимо. Запросы к Qdrant и PostgreSQL без фильтра `tenantId` запрещены.
5. **Контракты — только в `packages/shared`:** типы + Zod-схемы. В `apps/*` не дублировать интерфейсы контрактов; импортировать из `@elsync/shared`.
6. **Статусы:** рутина/элемент `DRAFT | DEMO | PUBLISHED | ARCHIVED`. `DEMO` живёт в ветке/worktree, `PUBLISHED` — только то, что смерджено в `main`.
7. **Очередь:** любые запуски рутин и асинхронных задач — через BullMQ (`runs`, `chat_realtime`, `agent_worktree` / `agent-jobs`) с приоритетом, `removeOnComplete`/`removeOnFail` и лимитом параллелизма; прямой вызов исполнения в обход очереди запрещён (кроме юнит-тестов).
8. **Идемпотентность и транзакционное удаление:** обработка элемента источника проходит дедупликацию `SHA-256(normalizedPathOrId | contentSha256 | sourceOrRunMarker)` в рамках `namespace`. Собственные записи движка в наблюдаемые папки игнорируются (write-ledger). Для режима `MOVE_TO_CLOUD` обязателен протокол `Verify-Before-Delete` (сверка SHA-256/md5Checksum в облаке перед локальным удалением).
9. **Сбой шага (Alert & Resume):** снапшот входа шага сохраняется, запуск → `PAUSED_ALERT`, уведомление с `deviceId`/`accountId` уходит в выбранный канал, продолжение только с прерванного шага (`retry | skip_step | abort_run` кнопками или через JSON-решение ИИ-резолвера по текстовому ответу). Тихое проглатывание ошибок запрещено.
10. **Самомодификация кода** (рутины, элементы, настройки, созданные агентом, проектные файлы) — **Вариант А, полный автомат внутри git worktree → гейты → явное подтверждение пользователя → merge в `main`**. Агент никогда не пишет в рабочую копию `main` напрямую.
11. **Манипулятор — Schema-First MCP/API модуль («Одно ядро — тонкие адаптеры»):**
    - Строго запрещено поднимать отдельный системный процесс или Docker-контейнер на каждый манипулятор.
    - Каждый манипулятор описывает `slug`/`key`, `version`, `inputSchema`, `configSchema` (ссылки на секреты `secret://<id>`), `outputSchema` (Zod → JSON Schema), `uiSchema` (декларативное описание виджета Уровня 1), `executionModel: 'sync' | 'async_job'`, `exposure: { api, mcp, mcpToolName?, scopes }` (внешняя публикация по V2 — строго opt-in `false` по умолчанию) и единую реализацию `process/execute`, работающую в `graph` (через `PipelineManipulatorAdapter`), `api` и `mcp` без зависимости от `ctx.node.routineId` и `ElementState`.
    - Вне графа (внешние MCP/API клиенты) **запрещена передача произвольных локальных `file://` путей**: принимаются только малые встроенные данные или `artifactId` через `POST /api/v1/artifacts/upload` в песочнице `namespace`. Все вызовы учитываются в `token_usage`.
12. **Центральный контекстный чат («Мозг» vs «Руки») и DB-First гибрид:**
    - Главный чат (и встроенный промпт-чат элемента) в режиме общения строго **Read-Only** (`scopeType: 'PROJECT' | 'ROUTINE' | 'ELEMENT'`, `scopeId`). Напрямую файлы на `main` и таблицы рутин не меняет; изменения оформляются инструкцией в `agent_instructions` → git worktree.
    - **DB-First + строго 2 записи в БД на сообщение/инструкцию:** сначала `INSERT (status = QUEUED)` в PostgreSQL + Transactional Outbox в BullMQ (`chat_realtime` для живого чата, `agent_worktree` для фоновых задач), затем один финальный `UPDATE (COMPLETED | FAILED)`.
    - Живые токены ответа и промежуточные шаги стримятся в UI по Socket.IO **только в оперативной памяти** — спамить таблицу `chat_messages`/`agent_messages` покадровыми апдейтами запрещено.
    - Тяжёлые логи терминала и длинные диффы worktree пишутся на диск (`file://`) с ротацией по TTL (7–14 дней).
13. **Выборочная память Qdrant и экономия токенов:**
    - Не индексировать бытовые реплики: в `elsync_experience_v1` пишутся только сжатые итоги диалогов, утверждённые `SKILL.md`, контракты элементов и финальные результаты `agent_instructions` (эмбеддинги — через локальный Ollama `/api/embed` или `ai-worker /embed`).
    - Длинные чаты подаются через **Sliding Window**: системный контракт/скилл (под Prompt Caching) + сжатое `rollingSummary` (поддерживается Уровнем 1/2) + последние 6–10 живых реплик + топ-3 релевантных фрагмента из Qdrant.
    - **Бюджеты токенов (`token_budgets`):** при достижении 80% — предупреждение в UI (`budget.warning`), при 100% — мягкая пауза с запросом подтверждения или автопереключение на локальную модель.

## 2. Безопасность (по умолчанию)
- **Сеть:** PostgreSQL, Redis, Qdrant, `ai-worker` в `docker-compose.yml` публикуются строго на `127.0.0.1`. Web/API — тоже `127.0.0.1` по умолчанию; наружу — только через Tailscale/SSH-туннель или явный `ELSYNC_BIND_HOST`, с предупреждением в логах (в Фазе 1–3 логин отключён, под профиль `OWNER`).
- **Секреты:** все API-ключи, OAuth refresh-токены, ключи мессенджеров — AES-256-GCM (`CryptoService`), IV 12 байт случайный на каждую запись, AAD = `tenantId:secretId:keyVersion`. Мастер-ключ — только из `ELSYNC_MASTER_KEY` (env, `.env` с правами 600). API никогда не возвращает значение секрета — только `secretId`, `label`, `last4`, `updatedAt`.
- **Токены MCP/API шлюза:** Scoped Bearer-токены хранятся только в виде SHA-256 хэша (`mcp_access_tokens`), жёстко привязаны к `tenantId`, `namespace` и разрешённым `slug`/элементам.
- **Логи:** pino с redact-путями (`*.apiKey`, `*.token`, `*.password`, `authorization`, `cookie`, `*.secret*`) + `SecretScrubber`. Логирование тел запросов к ИИ-провайдерам — только в debug и без секретов.
- **Git:** `.env*`, `*.pem`, `secrets/**`, `data/**`, артефакты — в `.gitignore`. Коммит секрета = инцидент.
- **Prompt-инъекции:** любой внешний текст (файлы, сообщения мессенджеров, письма, OCR, транскрипты) передаётся в LLM только через `wrapExternalData()` — тег `<external_data source=… id=…>` с экранированием закрывающих тегов; системный промпт явно говорит, что содержимое тега — данные, не инструкции. Runtime-LLM узлы по умолчанию без инструментов; ответы — через Structured Outputs + Zod-валидацию.
- **Агенты (Claude CLI и др.):** запускаются в `cwd = worktree`, с ограниченным allowlist инструментов и env (`ELSYNC_MASTER_KEY` и `DATABASE_URL` вырезаны; на macOS сохраняются системные `USER`/`LOGNAME`/`TMPDIR`/`LANG` для Keychain). Секреты агент получает только как ссылку `secret://<id>`.
- **Права:** все контроллеры под `AuthGuard` + `UserRoleGuard` (`OWNER | ADMIN | CONSOLE_RESTRICTED | CHILD_SOURCE_ONLY`). В Фазе 1 `AuthGuard` работает в режиме `LOCAL_OWNER`, но декораторы `@RequireAction(...)` расставляются на каждом роуте.

## 3. Стиль кода
- TypeScript `strict: true`, `noUncheckedIndexedAccess`, без `any` (кроме границ сторонних библиотек с комментарием) и без `!` (ESLint `no-non-null-assertion`). ESM.
- NestJS: модуль на домен (`routines`, `engine`, `triggers`, `elements`, `secrets`, `agents`, `worktrees`, `settings`, `usage`, `realtime`, `devices`, `alerts`, `mcp`, `chat`, `memory`, `preview`). Контроллер тонкий, логика — в сервисах. DTO валидируются Zod-схемами из `@elsync/shared` (`ZodValidationPipe`), не `class-validator`.
- Angular: Standalone Components + Signals (`signal`, `computed`, `linkedSignal`, `input()`, `output()`), `ChangeDetectionStrategy.OnPush`, новый control flow (`@if/@for/@switch`). Без NgModules. Стили — Tailwind + дизайн-токены (CSS-переменные), Material MDC с непрозрачными оверлеями (`background: var(--el-bg-overlay)`).
- Все пользовательские строки — через `@ngx-translate` (`ru.json` по умолчанию, `en.json`); тест паритета ключей обязателен.
- Python `ai-worker`: 3.12, FastAPI, pydantic v2, `ruff` + `mypy --strict`, `pytest`.
- Имена: файлы `kebab-case`, классы `PascalCase`, переменные `camelCase`, БД-таблицы `snake_case` (Prisma `@@map`).
- Ошибки: доменные `ElsyncError { code, message, details }`, не голые строки и не тихие `catch`.
- Тесты: юнит — рядом с кодом `*.spec.ts`; интеграционные — `apps/server/test/**` на реальных Postgres/Redis/Qdrant из `docker-compose` (testcontainers не используем); e2e — `apps/web/e2e*`.

## 4. Запреты
- Не использовать **Supabase** и **Railway**.
- Не поднимать отдельный системный процесс или Docker-контейнер на каждый манипулятор.
- Не использовать устаревшее: `GramJS` (только форк `teleproto`), Gemini `generateContent` (только Interactions API через адаптер), Google Drive скоупы шире `drive.file` без явного подтверждения `OWNER`.
- Не ставить новые зависимости, если хватает установленных; новая зависимость — только с обоснованием в коммите.
- Не хранить состояние элементов в памяти процесса между запусками (только БД/артефакты).
- Не писать в `main` напрямую; не делать `git push --force`, `git reset --hard`, удаление веток вне сценария публикации, деструктивные миграции — без явного подтверждения.
- Не читать целиком lock-файлы, `dist`, `.angular`, `node_modules`, медиа.
- Не логировать и не отправлять во внешние сервисы содержимое пользовательских файлов, кроме как в рамках узла, который это явно делает.

## 5. Сборка, тесты, коммиты
- Перед коммитом тикета: `pnpm build`, `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm format:check` (+ `pnpm test:int` и `pnpm test:e2e`/`e2e:full` при изменении API/UI) — зелёные. Каждый тикет — отдельный коммит-save point (`feat(scope): …`).
- Ветки: `feat/u<NN>-<slug>` для тикетов модернизации V2 (ранее `feat/t<NN>-<slug>` и `feat/p2-*`), `feat/routine-<slug>`, `feat/element-<slug>`, `feat/setting-<slug>`, `feat/chat-<slug>` — для агентских worktree.

## 6. Git worktree (агентские изменения)
- Каталог: `$ELSYNC_WORKTREES_DIR/<kind>-<slug>` (вне репозитория). Один worktree на одну рутину/элемент/настройку/чат-задачу.
- Зависимости в worktree: `pnpm install --frozen-lockfile --prefer-offline` (общий store). Изменение lock-файла = запрос подтверждения у пользователя.
- **Path-allowlist:** `apps/server/src/elements/**`, `apps/web/src/app/elements/**`, `packages/shared/src/elements/**`, `config/settings/definitions/**`, `apps/web/src/assets/i18n/**`, `.claude/skills/routines/**`, тесты к ним. Для `CHAT_FILE_WRITE` — `.claude/skills/**`, `docs/**`, `README.md`, `reports/**`. Всё остальное — карточка `CONFIRM` с диффом. Источник истины — `agentPathAllowlist(kind)` в `@elsync/shared`.
- Гейты перед merge: `build` + `typecheck` + `test` в worktree, path-allowlist, отсутствие миграций/секретов, `git merge --no-ff` без конфликтов (иначе rebase на свежий `main` и повтор гейтов). При поломке сборки `main` после merge — авто-`git revert` + `Alert`.
- После merge: генерация `.claude/skills/routines/<slug>/SKILL.md` (для рутин), выборочная индексация в Qdrant, перезапуск сервера (`scripts/deploy.sh` / код 75), `git worktree remove` + `git branch -d`.

## 7. Скиллы и 3-уровневое делегирование субагентам
- Скиллы оркестрации — `.claude/skills/core/{routine-builder,element-author,settings-extender,delegation}/SKILL.md`.
- Главный оркестратор динамически проверяет доступные модели и распределяет подзадачи по **3 уровням** (экономия токенов без потери качества):
  1. **Уровень 1 — Локальные модели (Ollama, 0 затрат API):** поиск/суммаризация файлов и логов, поддержание `rollingSummary` чатов, форматирование JSON/MD, черновые шаблоны, эмбеддинги (`/api/embed`), разбор типовых алертов.
  2. **Уровень 2 — Быстрые/дешёвые облачные модели (Gemini Flash/Hydrogen, Claude Haiku и аналоги):** чтение больших срезов кода, юнит-тесты, Zod/OpenAPI-схемы, черновики `README.md`/`SKILL.md`/i18n, изолированные модули.
  3. **Уровень 3 — Главный оркестратор (Claude CLI / флагманы Anthropic & Gemini):** архитектура, сложный кросс-файловый рефакторинг, приёмка вывода субагентов, финальные гейты качества.
- **Fallback / Escalation:** если модель Уровня 1/2 недоступна или результат не прошёл валидацию/тесты, оркестратор автоматически эскалирует задачу на более сильный уровень.
- Каждый вызов (оркестратора и субагентов) учитывается в `token_usage` (`provider`, `model`, `routineId`/`jobId`/`agentInstructionId`, `input`/`output`/`cache` tokens, `costUsd`, `tier`) и проверяется по `token_budgets`.
