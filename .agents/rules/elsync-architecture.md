---
trigger: model_decision
description: Full Elsync architecture invariants and V2→V3 vocabulary map — data contract, Queue Mode, idempotency, Alert & Resume, Action/Tool, DB-First console, 3-Tier RAG. Read when changing engine, data model, queues, actions, chat/console or RAG code.
---

# elsync — архитектурные инварианты целиком (V3)

Сокращённая версия — `elsync-core.md` §0–§1 (загружается всегда). Здесь — полный текст; читать при правке ядра, данных, очередей, Action, пульта или RAG.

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
    - Пульт и чат узла — строго **Read-Only** (`scopeType: 'PROJECT' | 'WORKFLOW' | 'NODE'`). Изменения кода/файлов — только `agent_instructions` → `agent_worktree` → git worktree. Исключение — режим `/work` треда с CLI-целью (полный контроль над репозиторием по команде владельца, `/read` — назад).
    - **Ровно 2 записи на сообщение/инструкцию:** `INSERT (QUEUED)` + постановка в BullMQ, затем один финальный `UPDATE (COMPLETED | FAILED)`. Токены и шаги стримятся по Socket.IO **только в RAM**; покадровые апдейты в БД запрещены. Тяжёлые логи/диффы — на диск (`file://`, TTL 7–14 дней).
13. **3-уровневое хранилище и RAG:**
    - Tier 1 Transit — отсев мусора и дедуп **до** записи в БД, STT/OCR в RAM/`tmpfs`, `wrapExternalData`;
    - Tier 2 RawArchive — оригиналы в PostgreSQL (`raw_archive_entries`, `contact_dossiers`), опц. `.md`-зеркало через write-ledger;
    - Tier 3 — в Qdrant `elsync_rag_v1` **только** сжатые единицы (rolling summary, key facts, досье) с `raw_entry_ids[]`. **Сырые реплики мессенджеров/чатов/логов в Qdrant напрямую не индексируются никогда.** `elsync_experience_v1` — только утверждённое (итоги, `SKILL.md`, контракты узлов, результаты `agent_instructions`).
    - Sliding Window чата: системный контракт (Prompt Caching) + `rollingSummary` + 6–10 реплик + топ-3 из Qdrant. Бюджеты `token_budgets`: 80 % — `budget.warning`, 100 % — пауза или локальная модель.
14. **Самомодификация кода** — полный автомат внутри git worktree → гейты → явное подтверждение пользователя → merge в `main`. Агент никогда не пишет в рабочую копию `main`.
15. **UI-First:** каждый тикет — вертикальный срез с видимым результатом в UI (`pnpm dev:ui` / `pnpm dev`, или `/lab` для серверных изменений) и скриншотами `pnpm ui:snap` в `reports/ui/<ticket>/`. Порядок: контракт → UI на фикстурах → сервер → e2e.
