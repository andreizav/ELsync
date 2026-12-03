# elsync — ядро правил (elsync-core, V3)

Нарушение правил из разделов «Инварианты» и «Безопасность» = блокер ревью, независимо от того, проходят ли тесты.
Нормативная спецификация — `docs/spec.md` (V3); план и порядок тикетов — `docs/v3-refactor-plan.md`; архив V2 — `docs/archive/`.

## 0. Переходный период V2 → V3
- Код до тикетов V3-03…V3-08 ещё использует словарь V2. Соответствие (V2 → V3): `Routine → Workflow`, `Element/ElementDefinition → Node/NodeDefinition`, `SOURCE → TRIGGER`, `MANIPULATOR → ACTION (Tool вне графа)`, `RECEIVER → DESTINATION (Delivery)`, `PipelineDataPayload → INodeExecutionData[]`, `PayloadSnapshot → ExecutionSnapshot`, `TransferReceipt → DeliveryReceipt`, tenant `local → owner`.
- **Новый код пишется только в словаре V3.** Правка старого модуля без его тикета-переименования — в стиле окружающего кода; переименование — только в своём тикете плана.
- Переходные алиасы (`@deprecated` типы, REST `/routines/*`, `/elements/*`, `NODE_KEY_ALIASES`) живут до V3-28 и не используются в новом коде.

## 1. Архитектурные инварианты
1. **Граф сценария (`Workflow`) — DAG:** `Triggers → Actions → Destinations`, ветвления по именованным портам (`fromPort`/`toPort`, напр. `true/false` у `flow.if.action`) и слияния (`flow.merge.action`), без циклов. Строгая проверка при запуске/публикации; в `DRAFT` допустима пошаговая сборка.
2. **Триггер — узел графа** (`kind: 'TRIGGER'`, `activation`). Отдельных «триггеров вне графа» нет; курсоры — в `trigger_states`.
3. **Изоляция:** каждый `NodeInstance` принадлежит одной версии одного сценария; `NodeDefinition` — шаблон/код. Общего мутабельного состояния между сценариями нет. У сценария — `enabled`, клонирование, `executionMode: auto | step_confirm`, приоритет, `concurrency`.
4. **Единый контракт данных:** узлы обмениваются только батчами `INodeExecutionData[]` из `@elsync/shared` (`json` ≤ 256 КБ, `binary` — `IBinaryFileRef` с `file://` строго внутри `ELSYNC_ARTIFACTS_DIR`, `pairedItem`, `meta { itemId, itemKey, rootItemId, origin, lineage, producedBy }`). Тяжёлое — только ссылкой, не в RAM/JSON/Redis. `contextMode: result_only | full_history`; на Destination — `preserveIncomingKind`.
5. **Мультитенантность с первого дня:** во всех таблицах и коллекциях Qdrant — `tenant_id` (единственный тенант — `owner`) и `namespace` (`default` | `workflow:<id>` | …). Запрос к PostgreSQL/Qdrant без фильтра `tenantId` запрещён на уровне типов (`TenantScoped`) и рантайма. `OriginContext { tenantId, namespace, workflowRunId, triggerType, deviceId?, accountId? }` — у каждого item, запуска, алерта, точки Qdrant.
6. **Контракты — только в `packages/shared`** (типы + Zod). В `apps/*` не дублировать; импортировать из `@elsync/shared`.
7. **Статусы:** сценарий/узел `DRAFT | DEMO | PUBLISHED | ARCHIVED`. `DEMO` — в ветке/worktree, `PUBLISHED` — только смерженное в `main`.
8. **Queue Mode:** `ELSYNC_PROCESS_ROLE = all | main | worker`. Main — HTTP/WS/вебхуки/слушатели триггеров и постановка задач; worker — исполнение (`workflow_runs`, `chat_realtime`, `ingestion_pipeline`, `rag_compaction`); `agent_worktree` — в main. Любой запуск — через BullMQ с детерминированным `jobId`, приоритетом, `removeOnComplete`/`removeOnFail` и лимитом параллелизма; исполнение в обход очереди запрещено (кроме юнит-тестов).
9. **Идемпотентность:** дедуп `SHA-256(normalizedPathOrId | contentSha256 | sourceOrRunMarker)` в `namespace`; ingestion — `SHA-256(tenantId | namespace | source | externalId | contentHash)`. Собственные записи движка в наблюдаемые места игнорируются (write-ledger). `MOVE_TO_CLOUD` — только `Verify-Before-Delete` по `DeliveryReceipt { verified, sha256 }`.
10. **Alert & Resume:** снапшот входа шага сохраняется, запуск → `PAUSED_ALERT`, уведомление с `deviceId`/`accountId`, продолжение с прерванного шага (`retry | skip_step | abort_run` или JSON-решение ИИ-резолвера). Тихое проглатывание ошибок запрещено.
11. **Action = Tool, Schema-First, «одно ядро — тонкие адаптеры»:**
    - одна реализация `execute` для `graph` (`WorkflowActionAdapter`), `api` и `mcp`, без зависимости от `ctx.node.workflowId` и `NodeState`;
    - манифест: `key` (суффикс `.trigger | .action | .destination | .delivery`), `version`, `inputSchema`, `configSchema` (секреты — `secret://<id>`), `outputSchema`, `uiSchema`, `executionModel: 'sync' | 'async_job'`, порты, `exposure { asMcp, asApi, visibility: 'private' | 'marketplace', mcpToolName?, scopes }` — всё **opt-in, по умолчанию закрыто**;
    - запрещён отдельный процесс/контейнер на узел. Пользовательский/динамический код — **только** в песочнице QuickJS/WASM (`worker_threads`-пул, ≤ 128 МБ, ≤ 30 с, без `fs/process/env/net/секретов`); `eval`/`new Function`/`vm` для пользовательского кода запрещены;
    - внешним клиентам (REST/MCP) запрещены `file://`/`binary.uri` → `403 ARTIFACT_PATH_FORBIDDEN`; только inline JSON ≤ 256 КБ или `artifactId` из `POST /api/v1/artifacts/upload` в `tenantId + namespace`. Все вызовы — в `token_usage`.
12. **Пульт («Мозг» vs «Руки»), DB-First:**
    - Пульт и чат узла — строго **Read-Only** (`scopeType: 'PROJECT' | 'WORKFLOW' | 'NODE'`). Изменения кода/файлов — только `agent_instructions` → `agent_worktree` → git worktree.
    - **Ровно 2 записи на сообщение/инструкцию:** `INSERT (QUEUED)` + постановка в BullMQ, затем один финальный `UPDATE (COMPLETED | FAILED)`. Токены и шаги стримятся по Socket.IO **только в RAM**; покадровые апдейты в БД запрещены. Тяжёлые логи/диффы — на диск (`file://`, TTL 7–14 дней).
13. **3-уровневое хранилище и RAG:**
    - Tier 1 Transit — отсев мусора и дедуп **до** записи в БД, STT/OCR в RAM/`tmpfs`, `wrapExternalData`;
    - Tier 2 RawArchive — оригиналы в PostgreSQL (`raw_archive_entries`, `contact_dossiers`), опц. `.md`-зеркало через write-ledger;
    - Tier 3 — в Qdrant `elsync_rag_v1` **только** сжатые единицы (rolling summary, key facts, досье) с `raw_entry_ids[]`. **Сырые реплики мессенджеров/чатов/логов в Qdrant напрямую не индексируются никогда.** `elsync_experience_v1` — только утверждённое (итоги, `SKILL.md`, контракты узлов, результаты `agent_instructions`).
    - Sliding Window чата: системный контракт (Prompt Caching) + `rollingSummary` + 6–10 реплик + топ-3 из Qdrant. Бюджеты `token_budgets`: 80 % — `budget.warning`, 100 % — пауза или локальная модель.
14. **Самомодификация кода** — полный автомат внутри git worktree → гейты → явное подтверждение пользователя → merge в `main`. Агент никогда не пишет в рабочую копию `main`.
15. **UI-First:** каждый тикет — вертикальный срез с видимым результатом в UI (`pnpm dev:ui` / `pnpm dev`, или `/lab` для серверных изменений) и скриншотами `pnpm ui:snap` в `reports/ui/<ticket>/`. Порядок: контракт → UI на фикстурах → сервер → e2e.

## 2. Безопасность (по умолчанию)
- **Сеть:** PostgreSQL, Redis, Qdrant, `ai-worker`, `worker` — строго `127.0.0.1`/внутренняя сеть docker. Web/API — `127.0.0.1` по умолчанию; наружу только Tailscale/SSH или явный `ELSYNC_BIND_HOST` с WARN в логах. Вебхуки: токен/HMAC на каждый триггер, лимит тела, rate limit.
- **Секреты:** AES-256-GCM (`CryptoService`), IV 12 байт случайный на запись, AAD = `tenantId:secretId:keyVersion` (смена `tenantId` = перешифровка через `CryptoService`, не SQL). Мастер-ключ — только `ELSYNC_MASTER_KEY` (`.env`, права 600). API не возвращает значения секретов — только `secretId`, `label`, `last4`, `updatedAt`.
- **Токены MCP/API:** только SHA-256 хэш (`mcp_access_tokens`), привязка к `tenantId`, `namespace`, `scopes`, разрешённым узлам.
- **Логи:** pino redact (`*.apiKey`, `*.token`, `*.password`, `authorization`, `cookie`, `*.secret*`) + `SecretScrubber`. Тела LLM-запросов — только debug и без секретов.
- **Prompt-инъекции:** любой внешний текст (файлы, мессенджеры, вебхуки, письма, OCR, STT) — только через `wrapExternalData()`; runtime-LLM узлы без инструментов, ответы — Structured Outputs + Zod.
- **Агенты (Claude CLI и др.):** `cwd = worktree`, allowlist инструментов и env (`ELSYNC_MASTER_KEY`, `DATABASE_URL` вырезаны; на macOS сохраняются `USER`/`LOGNAME`/`TMPDIR`/`LANG`). Секреты — только `secret://<id>`.
- **Права:** все контроллеры под `AuthGuard` + `UserRoleGuard` (`OWNER | ADMIN | CONSOLE_RESTRICTED | CHILD_SOURCE_ONLY`), `@RequireAction(...)` на каждом роуте (Фазы 1–3 — `LOCAL_OWNER`).

## 3. Стиль кода
- TypeScript `strict`, `noUncheckedIndexedAccess`, без `any` (кроме границ сторонних библиотек с комментарием) и без `!`. ESM.
- NestJS: модуль на домен (`workflows`, `engine`, `triggers`, `nodes`, `sandbox`, `ingestion`, `memory`, `chat`, `agents`, `worktrees`, `preview`, `mcp`, `secrets`, `settings`, `usage`, `realtime`, `devices`, `alerts`). Контроллер тонкий, логика — в сервисах. DTO — Zod из `@elsync/shared` (`ZodValidationPipe`), не `class-validator`.
- Узлы: `apps/server/src/nodes/{triggers,actions,destinations}/<key>/{manifest,handler,handler.spec}.ts`.
- Angular 22: Standalone + Signals (`signal`, `computed`, `linkedSignal`, `input()`, `output()`), `OnPush`, `@if/@for/@switch`, без NgModules. Tailwind + дизайн-токены, Material MDC с непрозрачными оверлеями (`var(--el-bg-overlay)`). Главный экран — Chat-First пульт; холст — вторичный.
- Все пользовательские строки — `@ngx-translate` (`ru.json` по умолчанию, `en.json`); тест паритета ключей и тест-сторож старых терминов обязательны.
- Python `ai-worker`: 3.12, FastAPI, pydantic v2, `ruff` + `mypy --strict`, `pytest`.
- Имена: файлы `kebab-case`, классы `PascalCase`, переменные `camelCase`, таблицы `snake_case` (`@@map`).
- Ошибки: `ElsyncError { code, message, details }`, не голые строки и не тихие `catch`.
- Тесты: юнит — `*.spec.ts` рядом с кодом; интеграционные — `apps/server/test/**` на реальных Postgres/Redis/Qdrant (без testcontainers); e2e — `apps/web/e2e*`.

## 4. Запреты
- Не использовать **Supabase** и **Railway**.
- Не поднимать отдельный процесс или контейнер на узел; динамический код — только QuickJS/WASM.
- Не использовать устаревшее: `GramJS` (только `teleproto`), Gemini `generateContent` (только Interactions API), Google Drive скоупы шире `drive.file` без подтверждения `OWNER`.
- Не вводить в новый код термины `Routine`, `Element`, `Source`, `Manipulator`, `Transformer`, `Receiver`, `PipelineDataPayload` (кроме адаптеров импорта V1 и миграций).
- Не ставить новые зависимости, если хватает установленных; новая — с обоснованием в коммите.
- Не хранить состояние узлов в памяти процесса между запусками (только БД/артефакты).
- Не писать в `main` напрямую; без явного подтверждения — никаких `git push --force`, `git reset --hard`, удаления веток вне сценария публикации, деструктивных миграций.
- Не читать целиком lock-файлы, `dist`, `.angular`, `node_modules`, медиа.
- Не логировать и не отправлять во внешние сервисы содержимое пользовательских файлов/сообщений, кроме узла, который это явно делает.

## 5. Сборка, тесты, коммиты
- Перед коммитом тикета: `pnpm format && pnpm build && pnpm typecheck && pnpm test && pnpm lint && pnpm format:check` (+ `pnpm test:int` и `pnpm test:e2e`/`test:e2e:full` при изменении БД/API/UI) — зелёные; `pnpm ui:snap` для UI-First отчёта.
- Коммит-save point на тикет: `feat(scope): V3-NN — …`; отметка `[x]` в `docs/v3-refactor-plan.md`.
- Ветки: `feat/v3-<phase>-<slug>` для тикетов V3; агентские worktree — `feat/workflow-<slug>`, `feat/node-<key>`, `feat/setting-<key>`, `feat/chat-<slug>`.

## 6. Git worktree (агентские изменения)
- Каталог: `$ELSYNC_WORKTREES_DIR/<kind>-<slug>` (вне репозитория). Один worktree на сценарий/узел/настройку/чат-задачу.
- Зависимости: `pnpm install --frozen-lockfile --prefer-offline`. Изменение lock-файла = запрос подтверждения.
- **Path-allowlist** (источник истины — `agentPathAllowlist(kind)` в `@elsync/shared`): `apps/server/src/nodes/**`, `apps/web/src/app/nodes/**`, `packages/shared/src/nodes/**`, `config/settings/definitions/**`, `apps/web/src/assets/i18n/**`, `.claude/skills/workflows/**` и тесты к ним; `CHAT_FILE_WRITE` — `.claude/skills/**`, `docs/**`, `README.md`, `reports/**`. Остальное — карточка `CONFIRM` с диффом. (До V3-08 действуют пути V2: `elements/**`, `.claude/skills/routines/**`.)
- Гейты перед merge: build + typecheck + test в worktree, allowlist, без миграций/секретов, `git merge --no-ff` без конфликтов (иначе rebase на свежий `main` и повтор). Поломка `main` после merge → авто-`git revert` + Alert.
- После merge: `.claude/skills/workflows/<slug>/SKILL.md`, выборочная индексация в Qdrant, перезапуск (`scripts/deploy.sh` / код 75, включая `worker`), `git worktree remove` + `git branch -d`.

## 7. Скиллы и 3-уровневое делегирование
- Скиллы оркестрации — `.claude/skills/core/{workflow-builder,node-author,settings-extender,delegation}/SKILL.md` (до V3-08 — `routine-builder`, `element-author`).
- **Tier 1 — локальные (Ollama / LM Studio, $0):** поиск/суммаризация, `rollingSummary`, RAG-компакция, форматирование JSON/MD, эмбеддинги, типовые алерты.
- **Tier 2 — быстрые облачные (Gemini Flash, Claude Haiku):** срезы кода, юнит-тесты, Zod/OpenAPI, черновики `README`/`SKILL.md`/i18n, изолированные модули.
- **Tier 3 — оркестратор (Claude CLI / флагманы):** архитектура, кросс-файловый рефакторинг, миграции, песочница, крипто, приёмка вывода субагентов, финальные гейты.
- Fallback/эскалация: недоступность или провал валидации/тестов → следующий уровень. Каждый вызов — `token_usage` (`provider`, `model`, `tier`, `workflowId`/`jobId`/`agentInstructionId`, токены, `costUsd`) и проверка `token_budgets`.
