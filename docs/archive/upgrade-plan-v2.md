> **Архив (план U01–U09 V2).** Заменено V3: [docs/spec.md](../spec.md), [docs/v3-refactor-plan.md](../v3-refactor-plan.md). Нормативно только там, где V3-спека явно ссылается на этот файл.

# elsync — Аудит репозитория (Gap Analysis) и План эволюции V2

> Базовая ветка аудита: `feat/p2-branch-lag-experience` (`b0a6a41`, поверх `main` = `b8ae808`).
> Базовая Фаза 1 (`T01`–`T10` + ревью `fix/phase1-review`) и пункты 1–2 из `§18` уже реализованы и проходят 429 юнит-тестов (`shared` 187, `server` 201, `web` 20, `ai-worker` 7, корневые 14), 72 интеграционных теста и Playwright E2E.

---

## 1. Аудит текущей кодовой базы (Reality Check & Gap Analysis)

### 1.1 Что уже есть и сохраняем без слома
| Область | Реализованные модули и файлы | Статус |
|---|---|---|
| **Контракты `@elsync/shared`** | `packages/shared/src/{common,origin,payload,element,routine,run,alert,device,agent,mcp,chat,memory,settings,google,realtime,stt}.ts` | Сохраняем и расширяем аддитивно |
| **Безопасность и секреты** | `apps/server/src/secrets/` (AES-256-GCM, ротация ключа), `security/` (`SecretScrubber`, `wrapExternalData`), `audit/`, `auth/` (`LOCAL_OWNER`, `UserRoleGuard`, `AccessGrant`, `OriginContextInterceptor`) | Сохраняем без изменений |
| **Движок рутин и триггеры** | `apps/server/src/engine/` (`RunsQueueService` на BullMQ `runs`, `RunExecutorService`, `RunRecoveryService`, `enumeratedAt`, пошаговые снапшоты), `triggers/` (`Chokidar`, `WriteLedger`, `DedupService` SHA-256) | Сохраняем, расширяем под `enabled`, `clone`, `MOVE_TO_CLOUD`, AI-резолвер алертов |
| **Элементы и MCP/API вызов** | `apps/server/src/elements/` (`ElementRegistry`, `ElementInvokerService`, `ElementStateService`, `ArtifactsService`, 7 встроенных элементов incl. `image.grayscale` на `sharp`), `apps/server/src/mcp/` (`elsync-mcp` stdio, `McpTokenService`, `McpToolsService`) | Ядро отличное; расширяем контрактом `uiSchema` и Streamable HTTP |
| **Google Drive OAuth (`drive.file`)** | `apps/server/src/integrations/google/` (`GoogleOAuthService` с PKCE и `scope-upgrade` до `drive.readonly`, `GoogleDriveClientService`, `gdrive.folder.source/receiver`) | Сохраняем как эталонный коннектор |
| **Git Worktree, Превью и CLI** | `apps/server/src/worktrees/` (`WorktreeService`, гейты, `behindMainCount` + `rebase`, авто-`revert`, `.claude/skills/routines/<slug>/SKILL.md`), `preview/` (`PreviewInstanceManager`, `node:http` HTTP+WS прокси), `agents/` (`CliAgentRunner`, `agent-jobs` BullMQ) | Сохраняем, переводим проброс на `agent_instructions` + дисковые логи + 3-уровневый делегатор |
| **ai-worker (Python 3.12 FastAPI)** | `apps/ai-worker/app/{main,config,stt,embed}.py` — рабочий `Faster-Whisper` (`/stt`) и `multilingual-e5-base` ONNX (`/embed`, 768) | Сохраняем; `/ocr`, `/vision`, `/pii/mask` — задел на Фазу 2 |
| **Инфраструктура и деплой** | `docker/docker-compose.yml` (`127.0.0.1`, Postgres+pgvector, Redis, Qdrant, nginx `/api`, `/socket.io`, `/preview/`), `scripts/{bootstrap.sh,deploy.sh}` | Сохраняем полностью |
| **UI (Angular 22 + Standalone + Signals)** | `apps/web/src/app/` — тёмная тема + Material с непрозрачными оверлеями, `@ngx-translate` RU/EN, `@foblex/flow` (создание рёбер, удаление узлов), мастер рутины, журнал шагов, «Похожий опыт», Настройки, `NodeConfigFormComponent`, `ChatPanelComponent` | Сохраняем, достраиваем 2-уровневый виджет, 3-секционный инспектор и бюджет-дашборд |

### 1.2 Что требует рефакторинга или достройки (Gap Analysis)
1. **Контракт манипуляторов (`packages/shared/src/element.ts`):**
   - Есть `key`, `inputSchema`, `outputSchema`, `exposure: { api, mcp }` (по умолчанию `true` у `MANIPULATOR`).
   - **Не хватает для V2:** явных полей `uiSchema` (декларативные контролы Уровня 1 + `customSlotSlug` Уровня 2), `executionModel: 'sync' | 'async_job'`, opt-in политики публикации наружу (`exposure = { api: false, mcp: false }` по умолчанию для новых манипуляторов, с проверкой совместимости встроенных) и `scopes` + `mcpToolName`, а также обёртки `PipelineManipulatorAdapter`.
2. **Жизненный цикл рутин и `Alert & Resume`:**
   - Есть `Routine.status`, `Run.enumeratedAt`, `AlertsService.applyAction` (`retry | skip_step | abort_run`), `AlertsService.reply` (сейчас только сохраняет текст `freeText`).
   - **Не хватает для V2:** флага `Routine.enabled` (вкл/выкл триггеров без архивации), `POST /routines/:id/clone`, верифицированного `MOVE_TO_CLOUD` (`Verify-Before-Delete` для `local.folder.source` + `gdrive.folder.receiver`) и автоматического ИИ-резолвера в `AlertsService.reply()` через `LlmGateway` (`alert_resolver` → `AlertResolution` JSON → возобновление шага).
3. **LLM Gateway и экономия токенов (`apps/server/src/usage/`):**
   - Есть `LlmGatewayService` для `ANTHROPIC` (сырой `fetch`), `OLLAMA` (`/api/chat`) и `OPENAI_COMPAT`. **Gemini** сейчас выбрасывает `501 GEMINI_ADAPTER_NOT_ENABLED`.
   - **Не хватает для V2:** рабочего `GeminiInteractionsAdapter` (`@google/genai` Interactions API — строго без legacy `generateContent`), Anthropic `/v1/messages/count_tokens` + `cache_control` (Prompt Caching), Ollama `/api/embed` как альтернативы/дополнения `ai-worker`, и таблицы/сервиса `token_budgets` (80% warning, 100% пауза/переключение на локальную модель).
4. **DB-First гибрид чата, очереди и стриминг:**
   - Сейчас `ChatService.postMessage` в режиме `CHAT_ONLY` вызывает `LlmGateway`/`CliAgentRunner` **синхронно внутри HTTP-запроса** без outbox, без статуса `QUEUED → COMPLETED|FAILED`, без стриминга токенов в RAM по Socket.IO и без Sliding Window / `rollingSummary`.
   - Нет таблицы `agent_instructions` (истории проброшенных инструкций по `scopeType | scopeId`), а логи/диффы `worktree` частично пишутся JSON в БД без TTL-очистки на диске.
5. **3-уровневое делегирование субагентам:**
   - `McpToolsService.handleDelegate` сейчас является заглушкой; отсутствует маршрутизатор по уровням 1 (Ollama) → 2 (Gemini Flash / Claude Haiku) → 3 (Claude CLI / флагманы) с автоэскалацией и учётом экономии токенов.
6. **Внешний Streamable HTTP MCP и песочница артефактов:**
   - Сейчас есть stdio `elsync-mcp` и внутренние `POST /api/v1/mcp/tools/{list,call}`.
   - **Не хватает:** стандартного Streamable HTTP эндпоинта `/api/mcp/streamable-http`, изолированного `/api/mcp/manipulators/:slug`, `/api/v1/manipulators/:slug/invoke` (с `async_job` + `GET /api/v1/jobs/:jobId`), `POST /api/v1/artifacts/upload` и запрета сырых `file://` для внешних MCP/API-клиентов.
7. **Реальные модули Фазы 2+ (зафиксировано при аудите — в коде пока нет):**
   - `@whiskeysockets/baileys` (WhatsApp Strict Read-Only + QR), `teleproto` (Telegram MTProto) / Bot API, `/ocr` + `/pii/mask` в `ai-worker`, полноценное управление парком устройств и Google OAuth логин пользователя — это **Фазы 2–4**, но архитектурные хуки под них подготавливаются в Фазе 1 V2.

---

## 2. Фаза 1 — Upgrade MVP (Тикеты `U01`–`U09`)

> Правило миграции: каждый тикет выполняется в ветке `feat/u<NN>-<slug>` от актуального `main`. Все текущие 429 юнит-тестов, 72 интеграционных теста и E2E должны оставаться зелёными после каждого тикета.

- [x] **U01 — Schema-First контракт манипуляторов (`uiSchema`, `executionModel`, opt-in `exposure`) и `PipelineManipulatorAdapter`** (`feat/u01-manipulator-contract-v2`)
  - `packages/shared/src/element.ts`: добавить опциональные (с безопасными дефолтами) поля `uiSchema`, `executionModel` (`'sync' | 'async_job'`), расширить `exposure` (`mcpToolName?`, `scopes?`, политика opt-in для новых `GENERATED`-элементов, без поломки встроенного `image.grayscale`), добавить схемы `ArtifactUploadResponseSchema` и `ManipulatorJobStatusSchema`.
  - `apps/server/src/elements/`: выделить `PipelineManipulatorAdapter`, гарантирующий работу одного `execute`/`process` в режимах `graph` (с `PipelineDataPayload` + BullMQ) и `api`/`mcp`.
  - **Приёмка:** существующие юнит/интеграционные тесты `@elsync/shared` и `elements` зелёные; новые тесты валидируют `uiSchema`, `executionModel` и отказ opt-out манипулятору при попытке `api`/`mcp` вызова.

- [x] **U02 — Аддитивная миграция PostgreSQL V2** (`feat/u02-db-schema-v2`)
  - `apps/server/prisma/schema.prisma` + аддитивная миграция `u02_v2_schema`:
    - `Routine.enabled Boolean @default(true)` (не путать с `status`);
    - `McpAccessToken`: `namespace String?`, `scopes String[] @default([])`;
    - `ChatThread`: `scopeType ChatScopeType @default(PROJECT)` (`PROJECT | ROUTINE | ELEMENT`), `scopeId String?`, `rollingSummary String?`, `delegationPolicy Json?`;
    - `ChatMessage`: `status OutboxStatus @default(COMPLETED)` (`QUEUED | COMPLETED | FAILED`), `modelUsed String?`, `inputTokens Int?`, `outputTokens Int?`;
    - Новые модели `AgentInstruction` (`agent_instructions`) и `TokenBudget` (`token_budgets`); опциональные поля `tier Int?` и `agentInstructionId String?` в `TokenUsage`.
  - Обновить `@elsync/shared` (`chat.ts`, `agent.ts`, `routine.ts`, `mcp.ts`) и `seed-database.ts` (идемпотентно).
  - **Приёмка:** `prisma migrate deploy` чисто накатывается поверх существующих миграций; тест паритета enum и все 72+ интеграционных теста зелёные.
  - Сделано: миграция `20261129150000_u02_v2_schema`; `status`/`scope`/`onLimitAction` — Postgres-enum (`agent_instruction_status`, `token_budget_scope`, `budget_limit_action`) вместо строк; контракты `AgentInstruction`/`TokenBudget` — в `packages/shared/src/instructions.ts` (в `agent.ts` дали бы цикл импорта с `chat.ts`); seed не менялся (дефолты колонок покрывают существующие строки); существующий тест паритета `apps/server/src/database/enum-parity.spec.ts` расширен новыми enum.

- [x] **U03 — Жизненный цикл рутин (`enabled`, `clone`), `MOVE_TO_CLOUD` и AI-резолвер `Alert & Resume`** (`feat/u03-engine-lifecycle-alerts`)
  - `RoutinesService` + `TriggersService`: учёт `Routine.enabled` (при `enabled = false` триггеры выключаются и ручной/cron запуск запрещается с `409 ROUTINE_DISABLED`), новый `POST /api/v1/routines/:id/clone` (клонирует рутину и граф в `DRAFT` без секретов).
  - `local.folder.source` + `RunExecutorService`: поддержка опции `MOVE_TO_CLOUD` с протоколом `Verify-Before-Delete` (локальный файл удаляется только после подтверждённого `sha256`/референса в приёмнике, в т.ч. `gdrive.folder.receiver`).
  - `AlertsService.reply()`: если задан профиль `alert_resolver`, свободный текст + контекст алерта (`deviceId`, `accountId`, входной снапшот, текст ошибки в `wrapExternalData`) уходят в `LlmGateway.complete` со схемой `AlertResolutionSchema`, автоматически применяя `retry | skip_step | abort_run` + `patchConfig` и возобновляя `Run` ровно с прерванного узла.
  - **Приёмка:** интеграционные тесты на реальной БД/BullMQ: `enabled=false` останавливает триггеры, `clone` копирует изолированные `NodeInstance`, `MOVE_TO_CLOUD` не удаляет файл при ошибке приёмника и удаляет при совпадении SHA-256, текстовый ответ на алерт через мок Ollama резолвит шаг и доводит `Run` до `SUCCEEDED`.
  - Сделано: `PATCH /routines/:id { enabled }` + `409 ROUTINE_DISABLED` (ручной и триггерный запуск), `POST /routines/:id/clone` = export → import (аудит `routine.clone`, право `edit` на тенант); `local.folder.source.transferMode = COPY | MOVE_TO_CLOUD`, квитанции приёмников `{ ref, sha256, verified }` — неподтверждённая доставка = сбой шага (`TRANSFER_RECEIPT_MISSING` / `TRANSFER_VERIFY_FAILED` → `PAUSED_ALERT`), `TransferReceipt` пишется в аудит (`transfer.move_to_cloud`, отдельной таблицы нет); ИИ-резолвер — `AlertAiDecisionSchema` в `@elsync/shared`, без права `edit` `patchConfig` отбрасывается, сбой модели оставляет алерт открытым (`alert.ai_resolver_failed`). Ветка от `feat/cli-local-model`: в `main` пока нет U02.

- [ ] **U04 — LLM Gateway v2: Gemini Interactions API, Anthropic `/count_tokens` + Prompt Caching, Ollama `/api/embed`, Бюджеты токенов** (`feat/u04-llm-gateway-budgets`)
  - `apps/server/src/usage/`:
    - Реализовать `GeminiInteractionsAdapter` (`@google/genai` Interactions API — строго без `generateContent`);
    - Anthropic: поддержка `cache_control` для системной базы + метод `countTokens` (`/v1/messages/count_tokens`);
    - Ollama: метод `embed` (`/api/embed`) в `MemoryService` / `AiWorkerService` fallback-цепочке при локальном развёртывании;
    - `TokenBudgetService` + REST `GET/PUT /api/v1/token-budgets`: проверка расхода до/после вызова модели (`job | session | daily`), при 80% публикация WS-события `budget.warning`, при 100% — `TOKEN_BUDGET_EXCEEDED` или автопереключение на локальный `OLLAMA` (по `onLimitAction`).
  - **Приёмка:** юнит- и интеграционные тесты на HTTP-моках для Gemini Interactions, Anthropic Prompt Caching/count_tokens и порогов 80% / 100% бюджета.

- [ ] **U05 — DB-First гибридный движок Чата (`chat_realtime`, 2 записи в БД, Socket.IO стрим в RAM, Sliding Window)** (`feat/u05-hybrid-chat-engine`)
  - Рефакторинг `ChatService`:
    - Привязка треда к `scopeType: 'PROJECT' | 'ROUTINE' | 'ELEMENT'` и `scopeId`; смена модели на лету с сохранением `modelUsed` в каждом сообщении.
    - Асинхронный поток: `POST /chat/threads/:id/messages` транзакционно пишет `ChatMessage` пользователя + пустой/pending ответ ассистента со статусом `QUEUED` (или отдельную outbox-запись) и ставит задачу в новую BullMQ-очередь **`chat_realtime`** (`removeOnComplete`, `removeOnFail`, rate limiting).
    - Воркер `chat_realtime` формирует контекст по **Sliding Window** (закэшированный контракт/скилл + `rollingSummary` + 6–10 последних реплик + топ-3 из Qdrant), стримит дельты в UI по Socket.IO (`chat.stream.delta`, **только в RAM, без промежуточных SQL UPDATE**) и делает ровно **один** финальный `UPDATE` (`status = COMPLETED | FAILED`, `content`, `inputTokens`, `outputTokens`, `modelUsed`).
    - Сохранение обратной совместимости REST (опциональный режим ожидания ответа или мгновенный возврат с `QUEUED` + `chat.message` по WS — адаптировать `worktree-publish.int.spec.ts` / `chat-file-write.int.spec.ts` без потери покрытий).
  - Сервис обновления `rollingSummary` при росте треда (делегируется Уровню 1/2).
  - **Приёмка:** счётчик SQL-запросов в интеграционном тесте доказывает ровно 2 записи (`INSERT` + финальный `UPDATE`) на ответ ассистента при множественных WS-дельт-событиях; тест переключения модели посреди диалога и тест Sliding Window.

- [ ] **U06 — Контур `agent_instructions`, 3-уровневое делегирование субагентам, дисковые логи и выборочная память Qdrant** (`feat/u06-subagents-instructions`)
  - Новый сервис `AgentInstructionsService` + контроллер `GET /api/v1/agent-instructions`, `POST /api/v1/agent-instructions`: 1-клик проброс из чата/элемента в `agent_instructions` → BullMQ-очередь **`agent_worktree`** → `WorktreeService` + `CliAgentRunner`.
  - Реальный `SubagentRouterService` + MCP-инструмент `delegate` (замена заглушки T08b): маршрутизация Уровень 1 (Ollama) → Уровень 2 (Gemini Flash / Claude Haiku) → Уровень 3 (Claude CLI) с автоматической эскалацией при провале валидации/тестов и записью `subagentRunsJson` + экономии токенов в `TokenUsage` (`tier`).
  - Тяжёлые логи терминала и длинные диффы worktree пишутся в файлы на диск (`ELSYNC_LOGS_DIR`, ссылка `logFileUri = file://...`) с периодической BullMQ-задачей ротации по TTL (7–14 дней).
  - Выборочная индексация в Qdrant: индексируются только итоги `agent_instructions`, `SKILL.md`, контракты элементов и сжатые `rollingSummary` (бытовые реплики чата не индексируются).
  - **Приёмка:** интеграционные тесты на эскалацию Tier 1 → Tier 2 → Tier 3 при сбое валидации, запись `logFileUri` + ротация просроченного файла, отсутствие индексации сырых чат-реплик в Qdrant.

- [ ] **U07 — Динамический MCP/API-шлюз (`/api/mcp/streamable-http`, `/api/mcp/manipulators/:slug`) и песочница артефактов** (`feat/u07-mcp-streamable-sandbox`)
  - `apps/server/src/mcp/`:
    - Streamable HTTP MCP-транспорт: общий `POST /api/mcp/streamable-http` и изолированный на один манипулятор `POST /api/mcp/manipulators/:slug` (Bearer-токен проверяется по `tenantId`, `namespace`, `slug`).
    - Псевдоним/маршрут `POST /api/v1/manipulators/:slug/invoke` с поддержкой `executionModel: 'async_job'` (мгновенный возврат `{ jobId }` + `GET /api/v1/jobs/:jobId`) и автогенерацией OpenAPI-схемы из Zod-схем каталога.
    - Песочница артефактов `POST /api/v1/artifacts/upload` (multipart/binary → `artifactId` внутри `namespace`); в `ElementInvokerService` при `invocation = 'api' | 'mcp'` сырые внешние `file://` пути отклоняются с `403 ARTIFACT_PATH_FORBIDDEN`, принимаются только `artifactId` или малые встроенные данные.
    - Поддержка CLI-алиаса `elsync-mcp --manipulator <slug>`.
  - **Приёмка:** интеграционные тесты на `/api/mcp/manipulators/:slug` (видит ровно один инструмент, отказывает с чужим `namespace`/`slug`), блокировку произвольного `file:///etc/passwd` извне (403) и работу через `artifactId` + `async_job`.

- [ ] **U08 — Двухуровневый Schema-Driven виджет UI и 3-секционный инспектор элемента** (`feat/u08-web-element-widget-v2`)
  - `apps/web/`:
    - Обновить `NodeConfigFormComponent` до рендерера Уровня 1 (чтение `uiSchema`: тумблеры, списки, выбор локальной папки, Google Picker/аккаунт, выбор `secret://<id>`, числовые лимиты, промпт-поля) + реестр Уровня 2 (кастомные Standalone-слоты по `slug`).
    - Добавить в инспектор/модалку элемента 3 связанные секции (§2.3): (1) Живой виджет настроек + секция MCP/API (тумблеры opt-in `asMcp`/`asApi`, эндпоинт `/api/mcp/manipulators/:slug`, кнопка выпуска scoped-токена и копирования JSON-сниппета); (2) Встроенный промпт создания/доработки элемента (текст + 🎙 + выбор оркестратора → `agent_instructions`); (3) История элемента (чат-сессии элемента и список выполненных `agent_instructions`).
    - Добавить UI клонирования и вкл/выкл рутины (`Routine.enabled`) в левое дерево и шапку рабочей области.
  - **Приёмка:** компонентные тесты Vitest на рендер Уровня 1 + слот Уровня 2 + секцию MCP/API + i18n паритет RU/EN; `ng build` без превышения бюджета и `FFxxxx`.

- [ ] **U09 — Центральный контекстный Read-Only чат UI, дашборд экономии токенов и E2E сценариев 1–3** (`feat/u09-web-chat-budgets-e2e`)
  - `apps/web/`:
    - Главный чат на экране: выбор контекста (`PROJECT` / текущая `ROUTINE` / выбранный `ELEMENT`), горячее переключение модели прямо в шапке треда с отображением `modelUsed` у реплик, приём стрима `chat.stream.delta` в RAM, кнопки 1-клик проброса (`Создать рутину`, `Создать элемент`, `Доработать элемент/рутину`, `Создать SKILL/README/отчёт`) в `POST /agent-instructions`.
    - Настройки → Токены: таблица и график экономии по уровням делегирования (Уровень 1/2/3), управление `token_budgets` (80%/100%) и баннер предупреждения в шапке.
    - Полное E2E-покрытие (`apps/web/e2e-full`) обновлённых эталонных Сценариев 1, 2 (переключение модели на лету + проброс в `agent_instructions` + бюджеты) и 3 (добавление зашифрованной настройки по инструкции).
  - **Приёмка:** все юнит-тесты, `test:int`, `test:e2e` и `test:e2e:full` зелёные; бандл `web` в рамках бюджета.

---

## 3. Дорожная карта Фаз 2–4 (после Upgrade MVP)

- **Фаза 2 — Интерактивные коннекторы, аудио и Alert & Resume в бою (Сценарий 4):**
  - WhatsApp на базе `@whiskeysockets/baileys` (режим `Strict Read-Only` + выдача QR через `UserInputRequest` по WebSocket, выбор чата/группы, доставка в JSON/`.md`).
  - Telegram на базе актуального форка `teleproto` (MTProto) + Bot API (запрещённый `GramJS` не используется).
  - Аудио-рутина: голосовое/аудио → `Faster-Whisper` (`/stt` в RAM) → структурированный `.md` в приёмник; подключение `/ocr`, `/vision` и `/pii/mask` в `apps/ai-worker`.
  - Доставка алертов в мессенджеры и отработка свободных текстовых ответов через локальную модель (`Alert & Resume`).
- **Фаза 3 — Парк устройств (Сценарий 5, ч. 1):**
  - Агенты для пультов управления, внешних HDD, мобильных телефонов (звонки/SMS/локальные папки), LAN-only узлов (колонка, камера TENVIS строго через сервер) и специализированных устройств (3D-принтер: схема → ИИ-манипулятор → печать) + Tailscale-маршрутизация.
- **Фаза 4 — Авторизация пользователей и гранулярный RBAC (Сценарий 5, ч. 2):**
  - Активация Google OAuth логина на фронтенде, управление пользователями и выдача ограниченных прав `CONSOLE_RESTRICTED` и `CHILD_SOURCE_ONLY` через `AccessGrant` UI.
