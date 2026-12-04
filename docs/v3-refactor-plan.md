# elsync V3 — план рефакторинга (N8N-Core + Chat-First + 3-Tier RAG + UI-First)

> Нормативная спецификация: [docs/spec.md](./spec.md). Правила: [.agents/rules/elsync-core.md](../.agents/rules/elsync-core.md).
> Архив V2: [docs/archive/spec-v2.md](./archive/spec-v2.md), [docs/archive/upgrade-plan-v2.md](./archive/upgrade-plan-v2.md).
> Дата: 2026-12-03. Статус: **Фаза 0 утверждена (2026-12-03), идёт Фаза 1**.

---

## Как читать этот план (экономия контекста)
Не читать целиком. Разделы: §0 Ревизия Git · §1 Принципы миграции (карта V2 → V3, ключи узлов) · §2 Тикеты по фазам (0 → 1 → 4a → 2 → 3 → 4b → 5) · §3 Риски.
- Открытые тикеты: `rg -n '^- \[ \]' docs/v3-refactor-plan.md`
- Один тикет: `rg -n 'V3-20 —' docs/v3-refactor-plan.md` → прочитать ~8 строк от найденной.
- Активный тикет и его объём дублируются в `.ai/tasks.md` — сначала смотреть туда.

---

## 0. Ревизия Git (Фаза 0, факты на 2026-12-03)

| Объект | Состояние | Вывод |
|---|---|---|
| `main` | `eef1566` (Merge `feat/p2-branch-lag-experience`) | Отстаёт от рабочей ветки на 9 коммитов, своих коммитов нет |
| `feat/u03-engine-lifecycle-alerts` | `3365f3f` = `main` + 9 коммитов: Step 0 V2 docs, U01, LM Studio (2), U02, Claude CLI на LM Studio/Ollama, U03 (3/3) | Линейная история, `HEAD..main` пуст → **fast-forward** без конфликтов |
| Ветки `feat/v2-upgrade`, `feat/lm-studio-provider`, `feat/u02-db-schema-v2`, `feat/cli-local-model`, `fix/audit-2026-11-29`, `feat/bootstrap-spec` | 0 коммитов вне `3365f3f` | Полностью влиты, удалять можно без потерь |
| 5 worktree в `../elsync-worktrees` (`element-can-some-files…`, `element-job-082dee79`, `routine-job-81fbb0e8`, `setting-a-new-provider-by-studio…`, `setting-connect-my-google-account`) | Чистые (0 изменений), на `b8ae808`/`a76bf9c`, 0 коммитов вне `3365f3f` | Устаревшие агентские DEMO; уникальной работы нет |

### V3-00G — Консолидация базы (требует явного «да», красная линия: запись в `main` + удаление веток)
1. `git switch main && git merge --ff-only feat/u03-engine-lifecycle-alerts` → `main = 3365f3f` (U01–U03, LM Studio, CLI на локальной модели, `agent_instructions`, `token_budgets` сохраняются целиком). Перед этим — полный набор гейтов на `3365f3f`.
2. Влить `feat/v3-p0-spec` (эта документация) в `main` fast-forward/`--no-ff` после утверждения.
3. `git worktree remove` ×5 + `git branch -d` для 5 агентских веток и 6 влитых веток (`-d`, не `-D`: git сам откажет, если что-то не влито). Записи `Worktree`/`AgentJob` в БД для этих веток → статус `DISCARDED` через API `POST /agent-jobs/:id/discard`, а не руками.
4. Все тикеты V3 ниже — от свежего `main`.

---

## 1. Принципы миграции

1. **Эволюционно, всегда зелёное.** Каждый тикет оставляет `build/typecheck/test/lint/format:check` зелёными (+ `test:int`/`e2e`, если затронуты БД/API/UI). Тесты не удаляются, а переносятся/переименовываются вместе с кодом.
2. **UI-First (вертикальные срезы, новое требование).** Каждый тикет заканчивается **видимым изменением в интерфейсе**:
   - порядок внутри тикета: контракт в `@elsync/shared` → UI на фикстурах/моках (сразу видно в `pnpm dev:ui`) → серверная реализация → снятие моков, e2e;
   - чисто серверные тикеты показывают результат в существующем экране (статусная полоса, журнал шагов, инспектор, тост) или на dev-странице `/lab`;
   - приёмка тикета включает скриншоты `pnpm ui:snap` (`reports/ui/<ticket>/*.png`, gitignored) и строку «Что увидеть: <URL/экран>» в отчёте;
   - поэтому **оболочка Chat-First пульта (часть Фазы 4) перенесена сразу после Фазы 1**, а каждый тикет Фаз 2–3 подключает свой кусок UI.
3. **Переходные алиасы.** Переименования идут в несколько тикетов, поэтому на переходе живут: `@deprecated` TS-алиасы (`type Routine = Workflow`), REST-алиасы `/api/v1/routines/*` → обработчики `/workflows/*`, импорт старого формата `elsync.routine` v1, таблица `NODE_KEY_ALIASES` старых ключей узлов. Всё это удаляется в `V3-28` скриптом-сторожем.
4. **Миграции БД — только неразрушающие:** `ALTER TABLE … RENAME`, `ALTER TYPE … RENAME VALUE`, `ADD COLUMN … DEFAULT`, data-migration в одной транзакции. Перед миграцией — `pg_dump` (как в `deploy.sh`). Каждая миграция в плане помечена 🔒 = ждёт моего подтверждения перед `migrate deploy` на dev-стеке.
5. **Не трогаем без нужды:** `CryptoService`/AES-256-GCM, `SecretScrubber`, `wrapExternalData`, Google OAuth (`drive.file` + PKCE), ai-worker STT/embed, провайдеры Anthropic/Ollama/LM Studio, `WorktreeService`, превью-прокси, `Verify-Before-Delete`, `Alert & Resume`. Они только переименовываются по словарю.
6. **Новые зависимости (обоснование в коммите):** `quickjs-emscripten` (V3-16), `rapidocr-onnxruntime` (V3-21). Остальное — на установленных пакетах (`bullmq`, `@socket.io/redis-adapter`, `chokidar`, `sharp`, `zod`, `@foblex/flow` уже есть).
7. **Делегирование (правило №2 директивы).** Аудит вхождений, черновики i18n/Zod/фикстур/доков — `agy --mode=plan` (Gemini, read-only) или субагенты Explore; файлы пишет и проверяет Claude. Миграции, Queue Mode, песочница, крипто, RAG-компактор, архитектура пульта — только Claude.

### Карта V2 → V3 (что куда переходит)
| V2 (код сейчас) | V3 | Тикет |
|---|---|---|
| `Routine`, `RoutineVersion`, `routines/` | `Workflow`, `WorkflowVersion`, `workflows/` | V3-04/05/06 |
| `ElementDefinition`, `ElementState`, `elements/` | `NodeDefinition`, `NodeState`, `nodes/` | V3-04/05/06 |
| `ElementKind SOURCE/MANIPULATOR/RECEIVER` | `NodeKind TRIGGER/ACTION/DESTINATION` | V3-04/05 |
| `PipelineDataPayload`, `PayloadSnapshot` | `INodeExecutionData[]`, `ExecutionSnapshot` | V3-03/05/13 |
| `TriggerSpec` (отдельно от узлов) | Узел `kind: TRIGGER` + `trigger_states` (курсоры) | V3-04/05/15 |
| `TransferReceipt` (аудит U03) | `DeliveryReceipt` | V3-13 |
| очередь `runs`, `agent-jobs` | `workflow_runs`, `agent_worktree` (+ `chat_realtime`, `ingestion_pipeline`, `rag_compaction`) | V3-12 |
| tenant `local` | tenant `owner`, namespace `default` / `workflow:<id>` | V3-03/05 |
| U04 LLM Gateway + бюджеты | V3-17 | — |
| U05 DB-First чат | V3-18 | — |
| U06 agent_instructions + субагенты | V3-19 | — |
| U07 MCP/API шлюз + артефакты | V3-20 | — |
| U08 Schema-Driven инспектор | V3-26 | — |
| U09 чат UI + бюджеты + E2E | V3-09/17/30 | — |

### Ключи встроенных узлов
| Было | Стало |
|---|---|
| `local.folder.source` | `local.folder.trigger` |
| `gdrive.folder.source` | `gdrive.folder.trigger` |
| `image.grayscale` | `image.grayscale.action` |
| `llm.transform` | `llm.transform.action` |
| `local.folder.receiver` | `local.folder.destination` |
| `gdrive.folder.receiver` | `gdrive.folder.destination` |
| `ui.notify.receiver` | `ui.notify.delivery` |
| — (новые) | `webhook.http.trigger`, `schedule.cron.trigger`, `chat.command.trigger`, `code.quickjs.action`, `flow.if.action`, `flow.merge.action` |

---

## 2. Тикеты (в порядке выполнения)

Формат: **ID — название** (`ветка`) · *Что увидеть* — видимый результат UI-First · *Приёмка*.
Общий гейт каждого тикета: `pnpm format && pnpm build && pnpm typecheck && pnpm test && pnpm lint && pnpm format:check` + `test:int` / `test:e2e` / `test:e2e:full` при изменении БД/API/UI; коммит `feat(scope): V3-NN — …`; `[x]` здесь.

### Фаза 0 — Документация и база
- [x] **V3-00 — Спецификация, правила и план V3** (`feat/v3-p0-spec`)
  `docs/spec.md` (V3), `.agents/rules/elsync-core.md`, `CLAUDE.md`, переходные пометки в `.claude/skills/core/**`, этот план; V2-документы → `docs/archive/`.
  *Приёмка:* утверждение пользователем («Утверждаю, начинай Фазу 1»).
- [x] **V3-00G — Консолидация Git** (см. §0) 🔒

### Фаза 1 — UI-First стенд, словарь и контракты
- [x] **V3-01 — UI-First стенд** (`feat/v3-p1-ui-first-bench`)
  - `pnpm dev:ui` — Angular dev-server с HMR на `127.0.0.1:4200` против mock-API (in-memory интерсептор на фикстурах `apps/web/src/app/testing/fixtures.ts`, расширяемых в каждом тикете), без Postgres/Redis.
  - `pnpm ui:snap [--ticket V3-NN]` — Playwright обходит список экранов/состояний и кладёт PNG (desktop 1440×900 + mobile 390×844) в `reports/ui/<ticket>/`; `reports/ui/` в `.gitignore`.
  - Dev-only маршрут `/lab` — галерея состояний компонентов (пустое/загрузка/ошибка/данные), не попадает в prod-сборку (`isDevMode` + отдельный lazy-chunk).
  - *Что увидеть:* `pnpm dev:ui` → `/lab` с текущими компонентами; скриншоты в `reports/ui/V3-01/`.
  - *Приёмка:* `pnpm dev:ui` стартует без БД; `ui:snap` детерминирован (фиксированные дата/шрифты); prod-бандл без `/lab` (проверка в тесте сборки).
- [x] **V3-02 — Словарь V3 в интерфейсе** (`feat/v3-p1-ui-terms`)
  - Только **значения** `ru.json`/`en.json`: «Рутина» → «Сценарий», «Источник» → «Триггер», «Манипулятор» → «Действие», «Приёмник» → «Доставка», «Элемент» → «Узел»; ключи i18n пока прежние (меняются в V3-07). Черновик — `agy`, сверка и запись — Claude.
  - Тест-сторож: значения i18n не содержат старых терминов (словарь запрещённых слов RU/EN).
  - *Что увидеть:* весь текущий UI уже говорит на языке V3.
  - *Приёмка:* паритет ключей RU/EN, сторож зелёный, e2e-смоук с новыми подписями.
- [x] **V3-03 — `@elsync/shared`: tenant `owner`, namespace, `ExecutionData`** (`feat/v3-p1-execution-data`)
  - `DEFAULT_TENANT_ID = 'owner'`, `DEFAULT_NAMESPACE = 'default'`, `workflowNamespace(id)` → `workflow:<id>`; тип `TenantScoped` для обязательного `tenantId` в репозиториях.
  - `execution-data.ts`: `IBinaryFileRef`, `INodeExecutionData`, `ExecutionItemMeta`, Zod (лимит 256 КБ на сериализованный `json`, `file://` только внутри `ELSYNC_ARTIFACTS_DIR`), `packItems/unpackItems`, `fromLegacyPayload()/toLegacyPayload()` для старых снапшотов.
  - *Что увидеть:* `/lab` → «ExecutionData viewer» (новый компонент инспекции батча на фикстурах: json-дерево, бинарные ссылки, lineage, pairedItem) — его же переиспользует журнал шагов в V3-13.
  - *Приёмка:* юнит-тесты схем и адаптера legacy ↔ V3 (круговое преобразование без потерь для `text|json|file|image|link`).
- [x] **V3-04 — `@elsync/shared`: `Node`, `Workflow`, `Run`, `Chat`, `Agent`, `Mcp`** (`feat/v3-p1-contracts`)
  - `node.ts` (вместо `element.ts`): `NodeKind`, `NodeManifest`, `NodeExposureSchema { asMcp, asApi, visibility, mcpToolName?, scopes }` (всё opt-in), `uiSchema`, `executionModel`, `outputPorts`.
  - `workflow.ts` (вместо `routine.ts`): `Workflow`, `WorkflowVersion`, `WorkflowGraph { schemaVersion: 2 }`, `GraphNode`, `GraphEdge { fromPort, toPort }`, `TriggerActivation`; `migrateGraphV1toV2()` (SOURCE + `TriggerSpec` → узел TRIGGER), `WorkflowExport { format: 'elsync.workflow', formatVersion: 2 }` + импорт v1.
  - `run.ts` → `WorkflowRun`, `WorkflowRunStep`, `DeliveryReceipt`; `chat.ts` → `ChatScopeType = 'PROJECT' | 'WORKFLOW' | 'NODE'`; `agent.ts` → `WorktreeKind = 'WORKFLOW' | 'NODE' | 'SETTING' | 'CHAT'`, `agentPathAllowlist` (новые пути + старые до V3-06); `memory.ts`, `instructions.ts`, `mcp.ts`, `realtime.ts` (`workflow.*` события).
  - Старые имена — `@deprecated` алиасы, чтобы `apps/*` собирались без изменений.
  - *Что увидеть:* `/lab` → карточки узлов TRIGGER/ACTION/DESTINATION и узел с портами `true/false` (на фикстурах V3).
  - *Приёмка:* все тесты `shared` перенесены на новые имена, тесты миграции графа v1 → v2 и импорта `elsync.routine` v1.
- [x] **V3-05 — Prisma: доменная модель V3 + tenant `owner`** (`feat/v3-p1-db-rename`) 🔒
  - Миграция `v3_domain_rename` (без потери данных): `routines→workflows`, `routine_versions→workflow_versions`, `element_definitions→node_definitions`, `element_states→node_states`, `payload_snapshots→execution_snapshots`, `triggers→trigger_states`; enum `element_kind` → `node_kind` (`SOURCE→TRIGGER`, `MANIPULATOR→ACTION`, `RECEIVER→DESTINATION`), `worktree_kind`, `chat_scope_type`; колонки `routine_id→workflow_id` и т.п.
  - Новые колонки: `namespace text not null default 'default'` в `workflows`, `chat_threads`, `secrets`, `node_definitions`; `node_definitions.visibility` (`private|marketplace`, default `private`), `expose_api/expose_mcp` (default `false`), `mcp_tool_name`, `scopes`.
  - SQL-миграция — **только DDL** (без `UPDATE tenant_id`); data-migration графа: `workflow_versions.graph` v1 → v2 (ключи узлов по таблице выше); tenant `local` → `owner` во всех `tenant_id` — только Node-транзакцией (см. spec §8.3); `pnpm --filter server tenant:migrate-owner [--dry-run]` для Qdrant payload `tenant_id`. Seed — `owner`, идемпотентно.
  - **Секреты:** AAD = `tenantId:secretId:keyVersion` (`crypto.service.ts:25`), поэтому смена tenant без перешифровки сломает расшифровку. `tenant:migrate-owner` перешифровывает все `secrets` через `CryptoService` (расшифровка с AAD `local` → шифрование с AAD `owner`, новый IV) в одной транзакции с `UPDATE tenant_id`, печатает только счётчики, пишет `tenant.migrate_owner` в `AuditLog`. Чистый SQL для `secrets` запрещён.
  - Prisma-модели и репозитории — новые имена; сервисы пока под старыми именами классов (меняются в V3-06).
  - *Что увидеть:* `pnpm dev` на реальном стеке — существующие сценарии/узлы на месте, в статусной полосе tenant `owner`.
  - *Приёмка:* миграция накатывается на копию dev-БД с данными и на пустую; `enum-parity.spec.ts`; все `test:int` зелёные; повторный запуск seed/скрипта — no-op.
  - *Итог (2026-12-03):* `20261203120000_v3_domain_rename` — только RENAME/ADD (PK/FK/индексы переименованы под Prisma, `migrate diff --exit-code` = 0 на пустой БД и копии dev); `trigger_states.node_key = COALESCE(source_node_key, trigger_key)` + `secret_hash`, уникальность `(workflow_version_id, node_key)` (валидатор: один триггер на узел); `tenant:migrate-owner` — режимы `rename` (ON UPDATE CASCADE) и `merge` (seed уже создал `owner`), перешифровка секретов, `origin` запусков/снапшотов, Qdrant, `AuditLog`. API остаётся V2 через мосты enum (`*ToV3/*FromV3` в `@elsync/shared`).
  - *Перенесено:* миграция ключей `node_definitions.key`/`implementation_path` по `NODE_KEY_ALIASES` — в V3-06 (вместе с переходом реестра на ключи V3 и раскладку `nodes/`); `workflow_versions.graph` v1 → v2 — в V3-13 (V2-код читает только граф v1; DAG-раннер V3 — там же).
- [x] **V3-06 — Сервер: модули `workflows` и `nodes`, REST/WS V3** (`feat/v3-p1-server-rename`)
  - `routines/` → `workflows/`, `elements/` → `nodes/{triggers,actions,destinations}/<key>/`, `NodeRegistry`, `NodeInvoker`, `NodeStateService`; ключи узлов по таблице, `NODE_KEY_ALIASES`.
  - REST `/api/v1/workflows/*`, `/nodes/*`, `/actions/:slug/invoke` (+ алиасы `/routines/*`, `/elements/*` с заголовком `Deprecation`); WS `workflow.updated`, `workflow.graph.updated`, комнаты `workflow:<id>` (+ дубль старых событий до V3-07).
  - *Что увидеть:* UI работает без изменений (через алиасы); в `/lab` → «API probe» показывает ответы новых эндпоинтов.
  - *Приёмка:* все unit/int тесты сервера перенесены; тест алиасов; `elsync-mcp` инструменты `node__<key>`.
  - *Итог (2026-12-03):* `src/workflows/`, `src/nodes/{triggers,actions,destinations}/<key>/` с ключами V3; `NodeRegistry`/`NodeInvoker`/`NodeStateService`/`WorkflowActionAdapter`; реестр и каталог понимают V2-ключи (`canonicalNodeKey`, `resolveCatalogKey`). Seed переводит данные tenant на ключи V3 идемпотентно (`node_definitions.key`/путь, слияние с уже сидированной V3-строкой, `elementKey` в графах, `mcp_access_tokens.node_keys`); dev-БД: 7 определений, 9 графов, повтор — no-op. REST V3: `/workflows/*` (граф v2 на чтение, запись через `migrateGraphV2toV1`), `/workflows/:id/runs` (`WorkflowRun`), `/nodes/*` (`NodeManifest`), `/actions/:slug/invoke` (inline `items`); `/routines/*`, `/elements/*`, `POST /routines/:id/runs` — `Deprecation: true` + `Link`. WS: дубль `workflow.*` в `workflow:<id>`/`run:<id>` (`realtimeEventToV3`). MCP: `node__<key>` (+ `element__*` до V3-28), `elsync-mcp --node` (алиас `--element`).
  - *Отложено:* `/runs/*` отдают V2-формы до переключения web (V3-07); `artifactIds` в `/actions/:slug/invoke` → 501 до `/artifacts/upload` (V3-20); активации `webhook`/`chat_command` при записи графа → 400 до DAG-раннера (V3-13).
- [x] **V3-07 — Web: слой данных и маршруты V3** (`feat/v3-p1-web-rename`)
  - `features/workspace` → `features/workflows`, сервисы/модели на V3-контрактах, маршруты `/workflows`, `/workflows/:id` (редирект со старых), ключи i18n `routine.*` → `workflow.*` и т.д.
  - *Что увидеть:* URL и все подписи — V3; e2e-скриншоты до/после в `reports/ui/V3-07/`.
  - *Приёмка:* `test:e2e` + `test:e2e:full` зелёные; снятие дублей старых WS-событий на сервере.
  - *Итог (2026-12-03):* `apps/web` переведён на маршруты `/workflows` и `/workflows/:id` (редирект с `/routines*`), `features/workflows/*` (`WorkflowGraph` v2, `WorkflowRunProgress`, `WorkflowCatalog`), `layout/workflow-tree`, диалоги/i18n-ключи V3 (`ru.json`/`en.json`), `MockBackend` V3 и `/lab` (`workflow-tree`, `workflow-canvas`, 20 скриншотов в `reports/ui/V3-07/`). Снято дублирование старых WS-событий на сервере (`workflow:<id>`, `workflow.*`, `workflow.run.*` напрямую). Проверено: `build` (prod `582.68 kB`), `typecheck`, `test`, `lint`, `format:check`, `test:int` (14 файлов), `test:e2e` (3), `test:e2e:full` (3).
- [x] **V3-08 — Агенты и скиллы V3** (`feat/v3-p1-agents-skills`)
  - `WorktreeKind`, ветки агентов `feat/workflow-*`, `feat/node-*`; path-allowlist `apps/server/src/nodes/**`, `apps/web/src/app/nodes/**`, `packages/shared/src/nodes/**`, `.claude/skills/workflows/**`; генерация `SKILL.md` в `.claude/skills/workflows/<slug>/`.
  - `.claude/skills/core/{workflow-builder,node-author,settings-extender,delegation}` (переименование + содержание V3).
  - *Что увидеть:* в карточке агентской задачи — новые ветки/пути; diff-панель показывает allowlist V3.
  - *Приёмка:* тесты allowlist/гейтов; `worktree-publish.int.spec.ts` зелёный.
  - *Итог (2026-12-03):* `agentPathAllowlist` переведён на `AGENT_V3_PATH_ALLOWLIST` (`nodes/**`, `.claude/skills/workflows/**`), `WorktreeService` создаёт ветки `feat/workflow-*`/`feat/node-*`/`feat/setting-*`/`feat/chat-*` и генерирует скилл в `.claude/skills/workflows/<slug>/SKILL.md` (`chore(skills): workflow ...`), добавлен MCP `update_workflow_graph` (+ алиас `update_routine_graph`). Переименованы и обновлены под V3 core-скиллы (`workflow-builder`, `node-author`, `settings-extender`, `delegation`); в `/lab` добавлена секция `agent-worktree-v3` (16 скриншотов в `reports/ui/V3-08/`). Проверено: `build`, `typecheck`, `test`, `lint`, `format:check`, `test:int` (14 файлов), `test:e2e`, `test:e2e:full`.

### Фаза 4a — Chat-First пульт (перенесено вперёд ради UI-First)
- [x] **V3-09 — Оболочка пульта** (`feat/v3-p4-command-chat-shell`)
  - `''` → `CommandChatPageComponent`; верхняя статусная полоса (`core.status`, устройства, открытые алерты, слот бюджета, селектор контекста `PROJECT/WORKFLOW/NODE`, переключатель модели); компактный левый навигатор (сценарии, архив, настройки); центральная лента + поле ввода с 🎙.
  - На текущем API чата (синхронный ответ) — стриминг подключается в V3-18 без смены компонентов.
  - *Что увидеть:* открываешь `http://127.0.0.1:4200/` — сразу пульт, не холст; mobile-скриншот 390 px.
  - *Приёмка:* компонентные тесты (Signals, OnPush), i18n-паритет, e2e: старт → отправка сообщения → ответ.
- [x] **V3-10 — Вторичный холст `WorkflowGraphDrawer`** (`feat/v3-p4-graph-drawer`)
  - Карточки `Workflow` в ленте (статус, последний запуск, ▶, `enabled`, клонировать); клик → правый split-view 50 % с `@foblex/flow`; полноэкранный `/workflows/:id`.
  - *Что увидеть:* «покажи сценарий Ч/б фото» → карточка → граф справа, лента слева.
  - *Приёмка:* e2e split-view ↔ fullscreen, тумблер `enabled` и клон через API.
- [x] **V3-11 — Интерактивные карточки в ленте** (`feat/v3-p4-chat-cards`)
  - `UserInputRequest` (QR, выбор папки, секрет — маскированно, дифф, CONFIRM), алерты с кнопками `retry/skip/abort` и свободным ответом (ИИ-резолвер U03) прямо в ленте.
  - *Что увидеть:* открытый алерт появляется карточкой в пульте и решается из чата.
  - *Приёмка:* компонентные тесты карточек, e2e алерта.

- [x] **V3-11a — Пульт-«телефон»: чат + пульт одним целым, контекст из навигации** (`feat/v3-p4-phone-console`) — вставлен по запросу владельца перед V3-18
  - `@elsync/shared`: `ConsoleContext`, `ConsoleScreen`, `ConsoleRemoteCommand` (+ zod-free подпуть `@elsync/shared/console-core`), `PostChatMessageRequest.context`, `ChatCard { type: 'screen' }`.
  - Сервер: контекст навигации в промпте Read-Only чата, фокус-сценарий из контекста, `openScreen` (только разделы настроек) → карточка `screen`.
  - Web: `/` → «Обзор»; справа — `PhoneConsoleComponent` (рамка iPhone, вкладки чат/узел/настройки/данные), `ConnectedModelsService` (только реально подключённые чат-модели), контекст из маршрута и фокуса узла, тред по контексту; селектор контекста и чип модели убраны из верхней панели; подключение узла (QR/вебхук/QuickJS) — экраном в пульте; «Добавить настройку» и снапшоты шагов — в пульт.
  - *Что увидеть:* `http://127.0.0.1:4200/` — обзор + «телефон» справа; переход в настройки/сценарий меняет строку контекста; клик по узлу WhatsApp на холсте → вкладка с QR-зоной; в выборе модели — только подключённые модели (`reports/ui/V3-11a/`).
  - *Приёмка:* юнит (shared `console.spec`, server `chat-reply`/`console-context`, web `console-context`/`connected-models`/`phone-console`), e2e `phone-console-smoke` + `graph-drawer` (контекст NODE, экран узла).
  - *Отложено:* транспорт `console.command` к устройству-пульту (`device:<id>`) и авторизация устройства — отдельный тикет Фазы устройств; реальный QR WhatsApp — с коннектором `whatsapp.baileys.trigger` (Фаза 3).

- [x] **V3-11b — Пульт: единый чат, композер в стиле Gemini/Claude, честный выбор моделей, навигация** (`feat/v3-p4-console-ux`) — вставлен по запросу владельца перед V3-19
  - **Чат без режимов:** разделение «Общение / Создание файлов» убрано вместе с логикой — `ChatThread.mode`, `worktreeJobId`, `ChatMessage.fileDiff`, `PostChatMessageResponse.jobId` и ветка `FILE_WRITE` в `ChatService` удалены; запрос с `mode` → 400. Изменения файлов — только `agent_instructions` → git worktree (V3-19). В БД колонки `chat_threads.mode` / `chat_messages.file_diff` остаются `@deprecated` до V3-28 (без деструктивной миграции).
  - **Композер:** одно поле `[+ документ] [Модель ▾] … [◔ контекст] [🎙] [↑]`; вложения — текстовые документы (≤ 5, ≤ 256 КБ) → `chat_messages.attachments` (миграция `20261203190000_v3_chat_attachments`, аддитивно) → в промпт только через `wrapExternalData` (`chat_attachment`); индикатор контекста — по `inputTokens + outputTokens` последнего ответа + оценка черновика к окну модели (`ProviderModelInfo.contextWindow`: LM Studio `/api/v0/models`, Gemini `inputTokenLimit`; иначе `contextWindowFor`).
  - **Модели:** меню по группам «Локальные / Облачные / CLI-агенты», «Подключить модели…»; причина «Anthropic в списке» и «Подключить не работает» — стенд `dev:ui` (фикстуры, `POST /providers` не мокался) → мок провайдеров stateful, у локальных — свои модели, в шапке — бейдж «Демо-данные».
  - **Оболочка:** шапка — только статус и глобальные переключатели; каталог узлов — «+ Узел» в редакторе сценария (и `/`), экспорт/переименование — меню «⋯» сценария, импорт/папка/каталог — меню «⋯» рядом с «+ Создать сценарий». Левая панель — SVG-иконки с подписями и подсказками, сворачивается в рейку «иконка + подпись».
  - *Что увидеть:* `http://127.0.0.1:4200/` — в композере пульта чип модели с меню групп и кольцо контекста; «+» прикрепляет `.md`; на `/workflows/:id` — «+ Узел» и «⋯»; в шапке нет Экспорт/Импорт/Триггеры/Действия (`reports/ui/V3-11b/`).
  - *Приёмка:* shared (`chat.spec`: нет режима, вложения и лимиты; `console.spec`: окно контекста), server (`sliding-window.spec`: вложения в `<external_data>`; int `chat-engine`: вложение = та же запись `INSERT`, `chat-cli-readonly`: `mode` → 400), web (`chat-composer.spec`, `chat-panel.spec`, `mock-backend.spec` «Подключить»), e2e `phone-console-smoke`/`canvas-smoke`.
  - *Отложено:* бинарные вложения (PDF/изображения/аудио) — через `artifactId` (V3-20) → OCR/STT; Anthropic `/v1/models` пока без окна контекста (оценка по семейству).

- [x] **V3-11c — Gemini CLI как второй CLI-оркестратор; «Отдать CLI-оркестратору» — выбранной модели** (`feat/v3-p4-gemini-cli`) — вставлен по запросу владельца после V3-19
  - **Gemini CLI:** автообнаружение `gemini` на `PATH` наравне с `claude` (постоянный путь вместо временного каталога fnm); аргументы/разбор `stream-json`/учёт токенов Gemini в `CliAgentRunner` (диалект по `cli_agents.type`), MCP-шлюз в `.gemini/settings.json` (вне git), Policy Engine (`.elsync/gemini-policy.toml`) как зеркало `--allowedTools` Claude, read-only чат `--approval-mode plan`; ключ — `GEMINI_API_KEY` (`authMode = api_key`), к отказу входа Google — подсказка перейти на API-ключ.
  - **Адресат кнопки:** `orchestratorForChatTarget` — CLI → он же; Anthropic → Claude CLI `--model`; Gemini → Gemini CLI `-m`; LM Studio / Ollama → Claude CLI на этой модели (`localProviderId`, проверка 400 `LOCAL_PROVIDER_INVALID`); OpenAI-compat — кнопка неактивна. Раньше при выбранной не-CLI модели инструкция молча уходила `claude_cli` без модели.
  - *Что увидеть:* в меню модели пульта — «gemini_cli (по умолчанию)» в группе «CLI-агенты»; на кнопке «⚡ Отдать CLI-оркестратору · Gemini CLI» / «· Claude CLI · qwen…»; Настройки → CLI-агенты — строка `GEMINI_CLI` (`reports/ui/V3-11c/`, секция `/lab` `cli-orchestrators`).
  - *Приёмка:* shared (`instructions.spec`: адресат по модели, `localProviderId` только Claude + `modelId`), server (`cli-agent-runner.gemini.spec`: разбор потока, склейка дельт, usage, env-ключ, локальная модель, подсказка входа; `cli-args.builder.spec`: аргументы, политика, settings; `cli-agents.service.spec`: путь fnm), web (`chat-panel.spec`: адресат и неактивная кнопка), int `gemini-cli-orchestrator` (фейковый `gemini`: чат plan, инструкция → worktree → DEMO_READY, `.gemini/` вне git, политика, токены; 400 для локальной модели не у Claude).
  - *Не сделано:* выбор конкретной модели Gemini для Gemini CLI в меню (сейчас — «по умолчанию» или модель Gemini-провайдера); реальный прогон Gemini CLI на машине владельца упирается в отказ входа Google — нужен ключ AI Studio.
### Фаза 2 — Ядро в стиле n8n
- [x] **V3-12 — Queue Mode: роли процессов и очереди** (`feat/v3-p2-queue-mode`)
  - `ELSYNC_PROCESS_ROLE = all | main | worker` (default `all`); main — HTTP/WS/вебхуки/слушатели триггеров/постановка; worker — потребители `workflow_runs`, `chat_realtime`, `ingestion_pipeline`, `rag_compaction`; `agent_worktree` — в main (репозиторий, `lock:git`, превью). Очередь `runs` → `workflow_runs` (дренаж: `RunRecoveryService` переставляет `QUEUED/RUNNING` из БД, старая очередь очищается после пустого дренажа). Graceful shutdown воркера.
  - `docker-compose.yml`: сервисы `server` (`role=main`) и `worker` (`role=worker`, без публикации портов).
  - *Что увидеть:* статусная полоса — «main ● / workers 2 ●», падение воркера → жёлтый статус.
  - *Приёмка:* int-тест: запуск из main выполняется отдельным worker-процессом; события доходят в UI через Redis adapter.
- [x] **V3-13 — DAG-раннер на `INodeExecutionData[]`** (`feat/v3-p2-dag-runner`)
  - `WorkflowValidatorService`: снят запрет `inDegree <= 1`, проверка портов, ацикличность; `WorkflowExecutorService`: передача `items[]` по рёбрам `fromPort → toPort`, `pairedItem`, снапшоты входа/выхода как `ExecutionSnapshot` (+ чтение legacy), `step_confirm`, `Alert & Resume`, `Verify-Before-Delete` по `DeliveryReceipt.sha256`.
  - *Что увидеть:* журнал шагов показывает батч `items[]` через ExecutionData viewer (из V3-03).
  - *Приёмка:* регрессия всех int-тестов движка U03 (MOVE_TO_CLOUD, AI-резолвер), новые тесты fan-in.
  - *Сделано:* граф v2 хранится нативно (downgrade `migrateGraphV2toV1` снят; строки v1 читаются через `migrateGraphV1toV2`, алиасы `/routines/*` — V2-представление поверх v2); проекции `edges.from_port/to_port`, `trigger_states.node_key`; валидатор на `findWorkflowGraphIssues` (fan-in, порты по каталогу, режимы активации триггера). Раннер: вход узла по `toPort`, V3-батч `ActionHandlerV3` + поштучный мост V2-манипуляторов, неактивная ветка → `SKIPPED` с `BRANCH_INACTIVE` (не PARTIAL), снапшоты `elsync.items/v3` (+ legacy через `fromLegacyPayload`), `GET /runs/:id/snapshots/:id` → `ExecutionSnapshotView`. MOVE_TO_CLOUD: квитанции всех активных Destination root item с `sha256 === contentSha256`, иначе `TRANSFER_RECEIPT_MISSING`/`TRANSFER_VERIFY_FAILED` → `PAUSED_ALERT`, аудит `delivery.move_to_cloud`/`delivery.kept`.
- [x] **V3-14 — `flow.if.action` и `flow.merge.action`** (`feat/v3-p2-flow-nodes`)
  - *Что увидеть:* на холсте узел If с портами `true/false`, Merge с двумя входами; живые бейджи по веткам.
  - *Приёмка:* юнит + int (ветвление и слияние по `meta.rootItemId`).
  - *Сделано:* контракты в `@elsync/shared/flow` (порты If `main → true/false`, Merge `0/1 → main`; операторы `equals…regex` с AND/OR; режимы `append | wait_all | merge_by_root`), порты в манифесте узла (`inputPorts/outputPorts`, сид → `node_definitions`), V3-батч-обработчики. Холст: коннектор 14×14 на каждый порт с подписью и живым бейджем items (`workflow.run.step.updated.ports`); рёбра создаются с портами. Фикс гонки `finalizePass` ↔ `skip_step` (итог алерта не перетирается).
- [x] **V3-15 — Триггеры как узлы графа** (`feat/v3-p2-triggers`)
  - `webhook.http.trigger` (`/webhooks/:namespace/:path`, токен на триггер, nginx location), `schedule.cron.trigger`, `chat.command.trigger`; `local.folder.trigger`/`gdrive.folder.trigger` с `activation`; типизированные контракты-заглушки `whatsapp.baileys.trigger`, `telegram.teleproto.trigger`.
  - *Что увидеть:* в инспекторе вебхук-триггера — URL + «Скопировать curl»; вызов curl → запуск виден в пульте.
  - *Приёмка:* int-тесты вебхука (401 без токена, дедуп), cron, перенос курсоров при публикации.
  - *Сделано:* встроенные триггеры `webhook.http.trigger`, `schedule.cron.trigger`, `chat.command.trigger` и контракты-заглушки `whatsapp.baileys.trigger`/`telegram.teleproto.trigger` (`0.1.0`), общий шлюз событийных запусков `EventRunService` (дедуп + перенос `secretHash`/`cursor` при публикации), `POST/GET /webhooks/:namespace/*path` вне `/api/v1` (SHA-256 токен / HMAC raw body ≤ 1 МБ / rate-limit / `on_finish`, `location /webhooks/` в `nginx.conf` и `proxy.conf.json`), `/команда` в чате → карточка `run`, `WebhookInspectorComponent` («Скопировать curl» + одноразовый выпуск/ротация токена) и секция `/lab` `graph-triggers-webhook` (`reports/ui/V3-15/`).
- [x] **V3-16 — Песочница QuickJS + `code.quickjs.action`** (`feat/v3-p2-quickjs-sandbox`) — новая зависимость `quickjs-emscripten`
  - `QuickJsSandboxService` в `worker_threads`-пуле: память ≤ 128 МБ, дедлайн 15 с (max 30), страховочный `worker.terminate()`, вход/выход — только JSON-клон `items[].json`, без `fs/process/env/net/секретов`.
  - *Что увидеть:* в инспекторе узла — редактор кода + «▶ Проверить на последнем входе» с результатом/ошибкой/временем.
  - *Приёмка:* тесты `while(true)` → `SANDBOX_TIMEOUT` без зависания воркера, аллокация > 128 МБ → `SANDBOX_OOM`, нет доступа к host globals.
  - *Сделано:* зависимость `quickjs-emscripten` (MIT, чистый WASM без нативной сборки); изолированный воркер `sandbox.worker.ts` (только `console`, `crypto.sha256`, `date.format`; лимит памяти до 128 МБ, таймаут до 30 с + страховочный `worker.terminate()`), пул `QuickJsSandboxService` (`SANDBOX_THREADS`), узел `code.quickjs.action` (сохраняет `pairedItem`/`lineage`), `POST /api/v1/sandbox/eval`, `QuickJsInspectorComponent` («▶ Проверить на последнем входе» + логи и таблица результата) и секция `/lab` `quickjs-sandbox` (`reports/ui/V3-16/`).
- [x] **V3-17 — LLM Gateway v2 и бюджеты токенов** (ex-U04) (`feat/v3-p2-llm-gateway`)
  - Gemini — только Interactions API; Anthropic `cache_control` + `count_tokens`; Ollama/LM Studio `/api/embed`; `TokenBudgetService` (80 % → `budget.warning`, 100 % → пауза или локальная модель).
  - *Что увидеть:* индикатор бюджета в статусной полосе, вкладка «Токены» с порогами.
  - *Приёмка:* HTTP-моки адаптеров, int-тест порогов.
  - *Сделано:* адаптеры вынесены из шлюза в `usage/adapters/*` (чистые классы на подменяемом `fetch`): Anthropic — системная база одним блоком с `cache_control: ephemeral` + `countTokens` (`/v1/messages/count_tokens`); Gemini — `GeminiInteractionsAdapter` (`POST /v1beta/interactions`, шаги `user_input/model_output`, `response_format` для JSON-схемы, `store: false`, ключ в `x-goog-api-key`; без `generateContent` и без SDK); Ollama — `/api/embed` с проверкой числа/размерности векторов, запасной путь эмбеддингов ai-worker → Ollama (`ELSYNC_EMBED_FALLBACK_OLLAMA_URL`/`_MODEL`, E5-префиксы). `TokenBudgetService` (окна `daily` UTC / `session` по треду / `job` по run/agentJob/instruction): прогноз до вызова (`count_tokens` у Anthropic, иначе эвристика) → 100 % `pause` = `TOKEN_BUDGET_EXCEEDED` 429 без вызова модели, `switch_to_local` = только Ollama/LM Studio кандидаты; факт после вызова → пересечения `warnRatio`/100 % публикуют `budget.warning`/`budget.exceeded` (без состояния в памяти). REST `GET/PUT/DELETE /api/v1/token-budgets` + контракт `TokenBudgetStatus` в shared. UI: индикатор в строке статуса (уровень + % самого «горячего» бюджета, тосты на событиях), панель бюджетов во вкладке «Токены», секция `/lab` `token-budgets` (`reports/ui/V3-17/`).
  - *Отложено:* карточка подтверждения в пульте при `pause` — с DB-First чатом (V3-18); `request.budget.sessionId` начнёт передаваться из чата там же. Enum в БД — `switch_to_local` (spec §13 называет `fallback_local`), миграция не нужна.
- [x] **V3-18 — DB-First чат (`chat_realtime`, стрим в RAM, Sliding Window)** (ex-U05) (`feat/v3-p2-chat-engine`)
  - *Что увидеть:* ответы в пульте печатаются потоком; модель меняется посреди диалога, у реплик — бейдж модели.
  - *Приёмка:* int-тест «ровно 2 записи на ответ» при N дельтах; Sliding Window.
  - *Сделано:* `POST /chat/threads/:id/messages` (CHAT_ONLY) — одна транзакция: реплика пользователя + реплика ассистента `INSERT (QUEUED)` + `updatedAt` треда, затем задача BullMQ `chat_realtime` (`jobId = chat-<replyId>`, приоритет 1, `removeOnComplete/Fail`; один ответ на тред за раз → 409 `CHAT_THREAD_BUSY`; без Redis → 503 `QUEUE_UNAVAILABLE`; `main` при старте переставляет застрявшие `QUEUED`). Воркер `ChatEngineService` (роль `worker`): Sliding Window (стабильный системный контракт под Prompt Caching + `rollingSummary` + 6–9 последних завершённых реплик + контекст проекта с топ-3 Qdrant), поток дельт `chat.stream.delta` только по Socket.IO (из JSON-ответа печатается лишь значение `reply` — `ReplyStreamExtractor`), ровно один финальный `UPDATE` (`COMPLETED | FAILED`, текст, `modelUsed`, токены, `tokenUsageId`, карточки) с guard по статусу. Потоковые адаптеры: Anthropic/OpenAI-compat/LM Studio — SSE, Ollama — NDJSON, Gemini Interactions — одной дельтой; запасной кандидат пробуется только до первой дельты. `rollingSummary` дописывается при сдвиге окна (профиль `subagent_tier1`, иначе модель треда), бюджет `sessionId = threadId` (V3-17). Web: реплика `QUEUED` печатается с кареткой, upsert по id (итог не откатывается к `QUEUED`), FAILED-реплика, отправка заблокирована, пока ассистент отвечает, лента прилипает к низу; секция `/lab` `chat-streaming` (`reports/ui/V3-18/`). Int-тест `chat-engine.int.spec.ts`: строковый триггер PostgreSQL на `chat_messages` доказывает ровно `INSERT (QUEUED)` + один `UPDATE` при ≥ 5 дельтах (и 0 записей во время потока), смену модели посреди треда, Sliding Window и сдвиг сводки; `worktree-publish`/`chat-file-write` адаптированы к асинхронному ответу без потери проверок.
  - *Отложено:* карточка подтверждения в пульте при `pause` бюджета — сейчас реплика `FAILED` с `TOKEN_BUDGET_EXCEEDED` в тексте (нужен новый тип `ChatCard`); потоковый режим Gemini Interactions; рендер markdown в ленте.
- [x] **V3-19 — `agent_instructions`, SubagentRouter, дисковые логи** (ex-U06) (`feat/v3-p2-subagents`)
  - *С V3-11b:* у чата нет режима записи — «Отдать CLI-оркестратору» из ленты создаёт `agent_instruction` (карточка `ChatCard { type: 'agent_instruction' }`); прежний путь `AgentJob CHAT_FILE_WRITE` → `fileDiff` в ленте заменяется этой карточкой.
  - *Что увидеть:* микро-плашки субагентов (`OCR`, `STT`, `RAG`, `QuickJS`) с уровнем `Tier 1 $0 / Tier 2 / Tier 3`; кнопка «Отдать CLI-оркестратору» → компактный виджет гейтов и «Опубликовать в main».
  - *Приёмка:* int-тест эскалации Tier 1 → 2 → 3, ротация логов по TTL.
  - *Сделано:* аддитивная миграция `20261203200000_v3_agent_instructions_namespace` (`namespace`, `workflow_id`); контракты `CreateAgentInstructionRequestV3`, `AgentInstructionView`, `SubagentRun`, `AgentInstructionLogResponse`, профиль `subagent_tier2`, события `agent.instruction.updated` / `subagent.run` в `@elsync/shared`. `AgentInstructionsService` + `GET/POST /api/v1/agent-instructions` + `GET /api/v1/agent-instructions/:id(/log)`: строгий DB-First («ровно 2 записи» в `agent_instructions` — `INSERT QUEUED` до BullMQ + один финальный `UPDATE DEMO_READY | FAILED`; `RUNNING` и `PUBLISHED` выводятся из `AgentJob`), карточка `agent_instruction` в ленте при передаче из чата, выборочная индексация итога `instruction_result` в `elsync_experience_v1` при `publish` (сырые реплики чата не индексируются). `SubagentRouterService` + MCP `delegate`: каскад Tier 1 (`subagent_tier1`, $0) → Tier 2 (`subagent_tier2`) → Tier 3 (`routine_build`) с валидацией `outputSchema` (Ajv2020), запретом эскалации при `TOKEN_BUDGET_EXCEEDED`, безопасным чтением файлов worktree через `wrapExternalData` и атрибуцией `tier`/`agentInstructionId`/`agentJobId` в `token_usage`. `AgentLogService`: потоковая запись вывода `CliAgentRunner` в `ELSYNC_LOGS_DIR/agent-jobs/<jobId>.log` с `SecretScrubber`, чтение хвоста по `file://` и ротация по `ELSYNC_LOG_TTL_DAYS` (7–14 дней). Web: `SubagentChipsComponent`, `AgentInstructionChatCardComponent` (гейты, хвост лога, «Опубликовать в main»), кнопка «Отдать CLI-оркестратору» в `ChatPanelComponent`, секция `/lab` `subagent-instructions` (`reports/ui/V3-19/`). Int-тест `subagents-instructions.int.spec.ts` с PG-триггером на 2 записи, эскалацией 1→2→3, ротацией TTL и проверкой Qdrant.
- [ ] **V3-20 — MCP/API шлюз и песочница артефактов** (ex-U07) (`feat/v3-p2-mcp-gateway`)
  - `POST /api/mcp/streamable-http`, `POST /api/mcp/tools/:slug`, `POST /api/v1/actions/:slug/invoke` (`sync`/`async_job`, `GET /api/v1/jobs/:jobId`), `POST /api/v1/artifacts/upload`, `403 ARTIFACT_PATH_FORBIDDEN`.
  - *Что увидеть:* в инспекторе Action — тумблеры `asMcp/asApi/visibility`, выпуск scoped-токена, JSON-сниппет для Claude Desktop.
  - *Приёмка:* int: инструмент виден только при opt-in, чужой namespace → 403, `file:///etc/passwd` → 403.

### Фаза 3 — Трёхуровневое хранилище и RAG
- [ ] **V3-21 — ai-worker `POST /ocr`** (`feat/v3-p3-ocr`) — новая Python-зависимость `rapidocr-onnxruntime` (CPU, ONNX)
  - *Что увидеть:* в пульте прикрепить фото чека → плашка `OCR · Tier 1 $0` → распознанный текст.
  - *Приёмка:* `pytest` + `mypy --strict`, лимиты размера/типа, файл только в `tmpfs`.
- [ ] **V3-22 — Уровень 1: `TransitIngestionService` + очередь `ingestion_pipeline`** (`feat/v3-p3-transit`)
  - Отсев мусора (пустые, статусы доставки, одиночные реакции), дедуп `SHA-256(tenantId|namespace|source|externalId|contentHash)`, STT/OCR в памяти, `wrapExternalData`.
  - *Что увидеть:* `/lab` → «Ingestion monitor»: принято / отсеяно (по причинам) / дубль.
  - *Приёмка:* юнит-тесты фильтров и дедупа; ничего не пишется в БД до прохождения фильтра.
- [ ] **V3-23 — Уровень 2: `RawArchiveEntry`, `ContactDossier`, Markdown-зеркало** (`feat/v3-p3-raw-archive`) 🔒
  - *Что увидеть:* экран «Архив и Память» → лента сырых записей по контактам/тредам.
  - *Приёмка:* int на реальной БД; зеркало `.md` защищено `WriteLedger` от петли.
- [ ] **V3-24 — Уровень 3: `RagCompactionService` + `elsync_rag_v1`** (`feat/v3-p3-rag-compaction`)
  - Rolling Summary, Key Facts, обновление `ContactDossier`; в Qdrant — только сжатые единицы с `raw_entry_ids[]`, `contact_id?`.
  - *Что увидеть:* в «Архив и Память» у досье — факты и сводки со ссылками «показать оригинал».
  - *Приёмка:* сторож-тест «сырые реплики не попадают в Qdrant»; int Tier 1 → 2 → 3.
- [ ] **V3-25 — Front-Agent: поиск по памяти и drill-down** (`feat/v3-p3-front-agent-rag`)
  - *Что увидеть:* «что мы договорились с Иваном по оплате?» → ответ со ссылками на факты и раскрытием оригиналов.
  - *Приёмка:* tenant/namespace-фильтр обязателен на уровне типов и рантайма (тест).

### Фаза 4b — Доводка UI
- [ ] **V3-26 — Schema-Driven инспектор узла** (ex-U08) (`feat/v3-p4-inspector`)
  - Уровень 1 из `uiSchema` (тумблеры, списки, папки, Google Picker, `secret://`, лимиты, промпты) + реестр Уровня 2 (кастомные слоты по `slug`) + блок `exposure`.
  - *Что увидеть:* каждый узел открывает единый инспектор с живыми контролами.
- [ ] **V3-27 — Роли агентов в UX и финальный i18n** (`feat/v3-p4-agent-roles`)
  - Явное разделение Front-Agent / Sub-Agents / CLI-Orchestrators в ленте; финальная вычитка RU/EN.

### Фаза 5 — Стабилизация
- [ ] **V3-28 — Сторож старой терминологии и удаление алиасов** (`feat/v3-p5-legacy-guard`)
  - `scripts/check-legacy-terms.mjs` + тест (allowlist: `docs/archive/**`, миграции Prisma, адаптеры импорта v1); удалить `@deprecated` алиасы, REST/WS-алиасы, `NODE_KEY_ALIASES` (кроме импорта v1).
- [ ] **V3-29 — Интеграционные тесты V3** (`feat/v3-p5-int`)
  - Queue Mode main/worker, ровно 2 записи на сообщение, Tier 1 → 2 → 3, QuickJS лимиты в воркере.
- [ ] **V3-30 — E2E Chat-First** (`feat/v3-p5-e2e`)
  - `test:e2e` и `test:e2e:full`: пульт → карточка сценария → холст → запуск → алерт → решение из чата.
- [ ] **V3-31 — Финализация документации** (`feat/v3-p5-docs`)
  - `README.md`, `docs/spec.md`, этот план (все `[x]`), скиллы `core/**`; ссылки `§N` в комментариях кода (сейчас указывают на нумерацию V2 — `docs/archive/spec-v2.md`) перевести на разделы V3.

---

## 3. Риски и решения, требующие подтверждения

| # | Вопрос | Предложение |
|---|---|---|
| 1 | UI-First меняет порядок фаз директивы | Пульт (V3-09…11) сразу после Фазы 1; каждый тикет — видимый срез. |
| 2 | Переименование таблиц/enum | `ALTER … RENAME` (данные сохраняются), не drop/create. 🔒 перед накатом. |
| 3 | Переходный период | Алиасы TS/REST/WS до V3-28, чтобы каждый тикет был зелёным. |
| 4 | Консолидация Git | ff `main` → `3365f3f`, удалить 5 worktree и 11 влитых веток (`-d`). |
| 5 | QuickJS блокирует event loop на время eval | Запуск в `worker_threads`-пуле, иначе 30-секундный цикл сорвёт продление lock BullMQ. |
| 6 | `agent_worktree` в Queue Mode | Потребитель остаётся в роли `main` (нужны репозиторий, `lock:git`, превью-прокси). |
| 7 | Делегирование Gemini | В этой сессии — `agy --mode=plan` (по `CLAUDE.md` верхнего уровня); MCP `delegate` — путь для агентов внутри elsync. |
