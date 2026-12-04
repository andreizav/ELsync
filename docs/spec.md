# elsync — спецификация V3 (N8N-Core + Chat-First + 3-Tier RAG + UI-First)

Статус: **целевая архитектура V3, утверждается в Фазе 0**. Дата: 2026-12-03.
Код на момент написания — V2 (`main` + U01–U03, словарь `Routine/Element/Source/Manipulator/Receiver`). Переход — по тикетам [docs/v3-refactor-plan.md](./v3-refactor-plan.md).
Правила и запреты — [.agents/rules/elsync-core.md](../.agents/rules/elsync-core.md). Этот документ — **что** строим, правила — **как**.
Неизменные операционные детали V2 (флаги Claude CLI, превью-прокси, гейты/публикация, bootstrap/deploy, Google OAuth) нормативны по [docs/archive/spec-v2.md](./archive/spec-v2.md) §10.2–10.6, §13.5, §15 с заменой терминов по словарю §1.2.

## Содержание
1. Обзор, словарь V3, UI-First
2. Архитектура: Queue Mode, монорепо, модули
3. Контракты `@elsync/shared`
4. Движок исполнения (DAG на `INodeExecutionData[]`)
5. Триггеры, вебхуки, анти-петля, дедупликация
6. Песочница QuickJS / WASM
7. Трёхуровневое хранилище и RAG
8. Схема PostgreSQL
9. Qdrant
10. REST API и MCP
11. WebSocket-события
12. Агентская оркестрация (git worktree)
13. LLM Gateway, бюджеты, 3-уровневое делегирование
14. ai-worker
15. Безопасность
16. UI/UX: Chat-First пульт и вторичный холст
17. Деплой
18. Допущения и открытые вопросы

> **Как читать (экономия контекста):** документ не читать целиком. Найти раздел — `rg -n '^## 7\.' docs/spec.md` (номер из оглавления выше), подраздел/термин — `rg -n 'INodeExecutionData' docs/spec.md`; читать только найденный диапазон строк.

---

## 1. Обзор, словарь V3, UI-First

### 1.1 Продукт
**Концепция № 1 (приоритет):** автономный персональный домашний сервер (Smart Home / Personal Ops / Marketing & Sales Automation) на `127.0.0.1` / LAN / Tailscale. Управляет парком устройств (смартфоны, планшеты, камеры через PiKVM/LAN, внешние HDD, микроконтроллеры, 3D-принтер), автоматизирует личные и бизнес-сценарии (WhatsApp, Telegram, Google Drive, локальные папки, чеки/аудио/документы), управляется голосом и текстом через единый **Chat-First пульт**.

**Концепция № 2 (задел без UI-оверинжиниринга):** мультитенантность и публикация узлов наружу закладываются в данные с первого дня:
- во всех таблицах PostgreSQL и коллекциях Qdrant — `tenant_id` (единственный тенант Фаз 1–3: **`owner`**) и `namespace` (`default` | `workflow:<id>` | `node:<key>` | `ingest:<source>`);
- запросы без `tenantId` запрещены на уровне типов (`TenantScoped<T>`) и рантайма (обёртки репозиториев/`MemoryService` бросают `TENANT_SCOPE_REQUIRED`);
- каждый `Action/Tool` — Schema-First (Zod → JSON Schema) с блоком `exposure` (§3.3).

### 1.2 Словарь V3 (старые термины упраздняются)
| Упразднено | V3 | Смысл |
|---|---|---|
| `Routine` / рутина | **`Workflow`** (UI: «Сценарий») | DAG узлов: `Workflow`, `WorkflowVersion`, `WorkflowGraph`, `/api/v1/workflows` |
| `Element`, `ElementDefinition`, `ElementKind` | **`Node`**, `NodeDefinition`, `NodeKind` | `TRIGGER \| ACTION \| DESTINATION`; `NodeManifest`, `NodeRegistry`, `NodeInvoker` |
| `Source` / источник | **`Trigger`** (Триггер) | Стартовый узел графа: `webhook.http.trigger`, `schedule.cron.trigger`, `local.folder.trigger`, `gdrive.folder.trigger`, `chat.command.trigger`, `whatsapp.baileys.trigger`, `telegram.teleproto.trigger` |
| `Manipulator` / `Transformer` | **`Action`** (в графе) / **`Tool`** (через MCP или LLM tool calling) | `image.grayscale.action`, `llm.transform.action`, `code.quickjs.action`, `flow.if.action`, `flow.merge.action` |
| `Receiver` / приёмник | **`Destination` / `Delivery`** (Доставка) | Доставка + квитанция `DeliveryReceipt`: `gdrive.folder.destination`, `local.folder.destination`, `ui.notify.delivery`, `telegram.delivery`, `whatsapp.delivery`, `device.command.delivery` |
| `PipelineDataPayload` | **`INodeExecutionData`** (батч `items[]`) | Контракт в стиле n8n (§3.2) |
| `PayloadSnapshot` | `ExecutionSnapshot` | Снапшот входа/выхода шага |
| `TransferReceipt` | `DeliveryReceipt` | Квитанция доставки (основа `Verify-Before-Delete`) |
| tenant `local` | tenant `owner` | Один владелец; `namespace` по умолчанию `default` |

Прочие термины: **WorkflowRun** — запуск версии сценария; **Item** — элемент батча `INodeExecutionData`; **RootItem** — item, порождённый триггером (единица прогресса `done/total`); **Step** — обработка батча одного root item одним узлом; **Worktree job** — агентская задача в git worktree; **Preview instance** — процесс сервера из worktree для DEMO.

### 1.3 Процесс разработки UI-First
Каждое изменение должно быть **сразу видно** владельцу:
1. Тикет = вертикальный срез: контракт `@elsync/shared` → UI на фикстурах (`pnpm dev:ui`, mock-API, HMR) → сервер → e2e.
2. Чисто серверные изменения показываются в существующем экране (статусная полоса, журнал, инспектор, тост) или на dev-странице `/lab` (галерея состояний компонентов; в prod-сборку не входит).
3. Приёмка тикета: скриншоты `pnpm ui:snap` (desktop 1440×900 + mobile 390×844) в `reports/ui/<ticket>/` и строка «Что увидеть» в отчёте.
4. Для живого просмотра с телефона: `pnpm dev` / `pnpm dev:ui` на `127.0.0.1:4200` + `tailscale serve` (наружу не биндить).

---

## 2. Архитектура

### 2.1 Queue Mode
```
                 ┌──────────────────────────── Сервер (OrbStack / Linux) ─────────────────────────────┐
 Браузер/телефон ─(127.0.0.1 / Tailscale)─► web (nginx, Angular SPA) ─/api,/socket.io,/webhooks─► server [role=main]
                 │                                                                                   │
                 │  server [role=main]: REST, Socket.IO (+redis-adapter), вебхук-шлюз, MCP-шлюз,      │
                 │     слушатели триггеров (Chokidar, cron, Drive polling, Baileys/teleproto, чат),   │
                 │     потребитель agent_worktree (git, превью, lock:git) ──► Claude CLI / Gemini CLI  │
                 │        │ enqueue                                                                   │
                 │        ▼                                                                          │
                 │  Redis (BullMQ: workflow_runs · chat_realtime · ingestion_pipeline · rag_compaction · agent_worktree; pub/sub)
                 │        │ consume                                                                   │
                 │        ▼                                                                          │
                 │  worker ×N [role=worker]: DAG-раннер, QuickJS-пул (worker_threads), LLM Gateway,   │
                 │     Transit ingestion, RAG-компактор; прогресс → Redis adapter → UI               │
                 │                                                                                   │
                 │  PostgreSQL 16 (+pgvector)      Qdrant (elsync_experience_v1, elsync_rag_v1)      │
                 │  ai-worker (FastAPI: /stt, /embed, /ocr)                                          │
                 └───────────────────────────────────────────────────────────────────────────────────┘
                   Внешние: Google Drive v3, Anthropic, Gemini (Interactions API), Ollama / LM Studio (LAN)
```
- `ELSYNC_PROCESS_ROLE = 'all' | 'main' | 'worker'` (default `all` для `pnpm dev`; в `docker-compose.yml` — `server` = `main`, `worker` = `worker`).
- Main никогда не исполняет узлы сам — только ставит детерминированные задачи (jobId = `runId` / `messageId` / `entryId`). Worker не поднимает HTTP (кроме внутреннего `/healthz` на loopback) и не держит слушателей триггеров.
- `agent_worktree` потребляется в main: ему нужны рабочая копия репозитория, `lock:git` и превью-прокси.
- Heartbeat ролей: каждый процесс пишет `proc:<role>:<hostname>:<pid>` в Redis (TTL 15 с) → `core.status.components.workers`.
- Graceful shutdown worker: перестать брать задачи → дождаться текущих шагов ≤ 60 с → закрыть очереди; незавершённое возвращает `RunRecoveryService`.

### 2.2 Монорепозиторий (целевой)
```
elsync/
├─ apps/
│  ├─ server/  src/{app,auth,audit,common,database,realtime,redis,security,secrets,settings,usage,
│  │               workflows,engine,triggers,nodes/{triggers,actions,destinations},sandbox,
│  │               ingestion,memory,chat,agents,worktrees,preview,mcp,integrations/google,devices,alerts,providers}
│  │           prisma/, test/ (int), test/e2e
│  ├─ web/     src/app/{core,layout,features/{command-chat,workflows,archive,alerts,devices,settings,lab},nodes,shared}
│  └─ ai-worker/ app/{main,config,stt,embed,ocr}.py
├─ packages/shared/src/{common,constants,origin,execution-data,node,workflow,run,alert,device,agent,
│                       instructions,chat,memory,ingestion,mcp,settings,google,realtime,stt,api}.ts
├─ config/settings/definitions/
├─ .claude/skills/core/{workflow-builder,node-author,settings-extender,delegation}/SKILL.md
├─ .claude/skills/workflows/<slug>/SKILL.md     (генерируется при публикации)
├─ .agents/rules/elsync-core.md
├─ docker/, scripts/, reports/ui/ (gitignored)
└─ docs/{spec.md, v3-refactor-plan.md, archive/}
```

### 2.3 Модули сервера
| Модуль | Ответственность |
|---|---|
| `auth` | `AuthGuard` (`LOCAL_OWNER` / `GOOGLE_OAUTH`), `UserRoleGuard`, `@RequireAction()`, `OriginContextInterceptor` |
| `workflows` | Папки, сценарии, версии графа, валидатор DAG, экспорт/импорт (`elsync.workflow` v2 + импорт `elsync.routine` v1), `enabled`, клон |
| `engine` | Очередь `workflow_runs`, `WorkflowExecutorService`, `step_confirm`, Alert & Resume, `RunRecoveryService`, Verify-Before-Delete |
| `triggers` | Активация TRIGGER-узлов: watch (Chokidar), schedule (BullMQ repeatable), poll (Drive changes), webhook, chat command; write-ledger; дедуп |
| `nodes` | `NodeRegistry`, каталог `NodeDefinition`, встроенные узлы, `NodeInvoker` (graph/api/mcp), `NodeStateService`, `ArtifactsService` |
| `sandbox` | `QuickJsSandboxService` + пул `worker_threads` (§6) |
| `ingestion` | `TransitIngestionService` (Tier 1), `RawArchiveService` (Tier 2), `RagCompactionService` (Tier 3) (§7) |
| `memory` | Qdrant-клиент с обязательным tenant-фильтром, эмбеддинги (ai-worker / Ollama), поиск опыта и RAG |
| `chat` | Треды пульта, DB-First сообщения, `chat_realtime`, Sliding Window, Front-Agent tools |
| `agents` | `CliAgentRunner`, `AgentInstructionsService`, `SubagentRouterService`, `UserInputRequest` |
| `worktrees`, `preview` | `WorktreeService`, гейты, publish/merge, `PreviewInstanceManager`, прокси |
| `mcp` | stdio `elsync-mcp`, Streamable HTTP шлюз, `McpTokenService` |
| `usage`, `providers` | `LlmGatewayService`, адаптеры, `TokenUsage`, `TokenBudgetService`, обнаружение LM Studio/Ollama |
| `secrets`, `security`, `audit` | AES-256-GCM, `SecretScrubber`, `wrapExternalData`, `AuditLog` — без изменений V2 |
| `realtime`, `devices`, `alerts`, `integrations/google`, `settings` | Как в V2, словарь V3 |

---

## 3. Контракты `@elsync/shared`

Каждый тип имеет Zod-схему (`XxxSchema`), тип — `z.infer`. Node-специфичные интерфейсы обработчиков (Buffer, потоки) живут в `apps/server/src/nodes/node-handler.ts`.

### 3.1 Константы и OriginContext
```ts
export const DEFAULT_TENANT_ID = 'owner';
export const DEFAULT_NAMESPACE = 'default';
export const workflowNamespace = (workflowId: string) => `workflow:${workflowId}` as const;
export const INLINE_JSON_LIMIT_BYTES = 256 * 1024;

export type TriggerType = 'manual' | 'schedule' | 'file_watch' | 'drive_changes' | 'webhook'
  | 'chat_command' | 'messenger' | 'device' | 'api' | 'mcp';

export interface OriginContext {
  tenantId: string;            // 'owner'
  namespace: string;           // 'default' | 'workflow:<id>' | ...
  workflowRunId: string;       // для api/mcp — invocationId
  triggerType: TriggerType;
  triggeredAt: string;         // ISO-8601
  deviceId?: string;
  accountId?: string;          // 'google:<email>', 'whatsapp:<jid>', 'telegram:<id>'
  userId?: string;
}
```

### 3.2 ExecutionData (`execution-data.ts`, заменяет `payload.ts`)
```ts
export type ItemKind = 'text' | 'file' | 'image' | 'audio' | 'video' | 'link' | 'json' | 'alert';

export interface IBinaryFileRef {
  /** Только file:///... внутри ELSYNC_ARTIFACTS_DIR; для > 256 КБ и любых бинарей */
  uri: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  remote?: { provider: 'gdrive'; fileId: string; parents?: string[] };
}

export interface ExecutionItemMeta {
  itemId: string;              // uuid v7
  itemKey: string;             // SHA-256 ключ идемпотентности (§5.3)
  rootItemId: string;          // item триггера, от которого произошёл этот item (единица прогресса и join)
  kind?: ItemKind;             // семантический тип (для preserveIncomingKind и UI)
  origin: OriginContext;
  lineage: string[];           // itemId предков в рамках workflowRunId
  producedBy?: { nodeId: string; nodeKey: string; nodeVersion: string };
}

export interface INodeExecutionData {
  json: Record<string, unknown>;                    // ≤ 256 КБ сериализованно
  binary?: Record<string, IBinaryFileRef>;          // имя свойства → файл ('data' по умолчанию)
  pairedItem?: { item: number; input?: number };    // индекс item во входном батче / номер входного порта
  meta?: ExecutionItemMeta;                         // обязателен внутри графа; сервер заполняет при api/mcp
}

export type NodeOutput = INodeExecutionData[][];    // [portIndex][item]; для одного выхода — [[...items]]
```
- Zod-валидатор `json` отклоняет > 256 КБ (`EXECUTION_DATA_TOO_LARGE`) — крупное уходит в `binary`.
- Хелперы: `packItems()`, `unpackItems()`, `itemText(item)`, `fromLegacyPayload(p)` / `toLegacyPayload(i)` (чтение снапшотов V2; `data: string` → `json.text`, `data: object` → `json`, `files[]` → `binary.file0..N`, `kind` → `meta.kind`).
- Внешние клиенты (REST/MCP) **не могут** передавать `binary.*.uri` — только inline `json` или `artifactId` (§10.3).
- **Реализация V3-03 (переходные детали):** V3-`OriginContext` живёт в `@elsync/shared` как `ExecutionOriginContext` (имя `OriginContext` занято V2-формой с `runId/sourceType`, пока сервер не переведён в V3-06); `TriggerType` дополнен переходными `event` (канал `TriggerActivation.mode = 'event'`) и `calendar` (до V3-28). `ExecutionItemMeta` дополнен `labels?` (метки узлов, бывш. V2 `meta`) и `legacy? { dataShape, sourceType, createdAt }` — только у items из `fromLegacyPayload`, чтобы круговое V2 → V3 → V2 было без потерь (массив `data` → `json.items`, скаляр → `json.value`); удаляется в V3-28. Проверка каталога артефактов — `isArtifactUriInside(uri, ELSYNC_ARTIFACTS_DIR)`; Zod-схема статически запрещает `..`, `\`, NUL и пустые сегменты.

### 3.3 Узлы (`node.ts`, заменяет `element.ts`)
```ts
export type NodeKind = 'TRIGGER' | 'ACTION' | 'DESTINATION';
export type LifecycleStatus = 'DRAFT' | 'DEMO' | 'PUBLISHED' | 'ARCHIVED';
export type NodeVisibility = 'private' | 'marketplace';

export interface NodeExposure {
  asMcp: boolean;              // default false (opt-in)
  asApi: boolean;              // default false (opt-in)
  visibility: NodeVisibility;  // default 'private'
  mcpToolName?: string;        // default 'node__<key с _ вместо .>'
  scopes: string[];            // default []
}

export interface NodePort { name: string; label: { ru: string; en: string } } // 'main' | 'true' | 'false' | ...

export interface NodeManifest {
  key: string;                 // 'image.grayscale.action' — суффикс = вид узла
  version: string;             // semver
  kind: NodeKind;
  name: { ru: string; en: string };
  description: { ru: string; en: string };
  inputPorts: NodePort[];      // TRIGGER — []; Merge — 2+
  outputPorts: NodePort[];     // DESTINATION — []; If — true/false
  inputKinds: ItemKind[];
  outputKinds: ItemKind[];
  configSchema: JsonSchema;    // Zod → JSON Schema; секреты — только 'secret://<id>'
  uiSchema?: UiSchema;         // Уровень 1 (контролы) + customSlotSlug (Уровень 2)
  inputSchema?: JsonSchema;    // ACTION: аргумент вызова через api/mcp
  outputSchema?: JsonSchema;   // ACTION: результат
  executionModel: 'sync' | 'async_job';             // default 'sync'
  exposure: NodeExposure;      // TRIGGER/DESTINATION: asMcp = asApi = false всегда
  activationModes?: TriggerActivation['mode'][];    // только TRIGGER
  requiredSecrets?: string[];
}
```
Обработчики (сервер):
```ts
export type NodeInvocation = 'graph' | 'api' | 'mcp';
export interface NodeContext {            // ex-ElementContext
  origin: OriginContext; invocation: NodeInvocation;
  node: { id: string; workflowId?: string /* только graph */; config: unknown; contextMode: ContextMode };
  secrets; artifacts; ledger; llm; sandbox; progress; log; signal;   // как в V2 + sandbox (§6)
}
export interface TriggerHandler {
  enumerate(ctx: NodeContext): AsyncIterable<INodeExecutionData>;    // ручной/schedule-проход
  watch?(ctx: NodeContext, emit: (items: INodeExecutionData[]) => void): Promise<() => Promise<void>>;
  countHint?(ctx: NodeContext): Promise<number | undefined>;
}
export interface ActionHandler {
  execute(input: INodeExecutionData[][] /* [inputPort][item] */, ctx: NodeContext): Promise<NodeOutput>;
}
export interface DestinationHandler {
  deliver(items: INodeExecutionData[], ctx: NodeContext): Promise<DeliveryReceipt[]>;  // по квитанции на item
}
```
- Action — **одна реализация** для `graph` (через `WorkflowActionAdapter`), `api` и `mcp`; не зависит от `ctx.node.workflowId` и `NodeState`. Кому они нужны — `exposure.asApi = asMcp = false`.
- Запрещён отдельный процесс/контейнер на узел; динамический код — только `code.quickjs.action` в песочнице (§6).

### 3.4 Сценарий и граф (`workflow.ts`, заменяет `routine.ts`)
```ts
export type ExecutionMode = 'auto' | 'step_confirm';
export type ContextMode = 'result_only' | 'full_history';

export type TriggerActivation =
  | { mode: 'manual' }
  | { mode: 'watch'; debounceMs?: number }                 // local.folder.trigger
  | { mode: 'poll'; pollSec: number }                      // gdrive.folder.trigger
  | { mode: 'schedule'; cron: string; tz: string }         // schedule.cron.trigger и любой enumerate-триггер
  | { mode: 'webhook'; method: 'GET' | 'POST'; path: string }  // webhook.http.trigger
  | { mode: 'chat_command'; command: string }              // chat.command.trigger ('/photos-bw')
  | { mode: 'event'; channel: string };                    // whatsapp/telegram/device (Фазы 3+)

export interface GraphNode {
  id: string;                  // nodeKey, uuid v7, стабилен между версиями
  nodeType: string; nodeVersion: string;   // NodeManifest.key / version
  label: string; config: unknown;
  activation?: TriggerActivation;          // только TRIGGER; enabled триггера = Workflow.enabled ∧ !node.disabled
  disabled?: boolean;
  contextMode: ContextMode;                // default 'result_only'
  preserveIncomingKind?: boolean;          // только DESTINATION, default true
  status: LifecycleStatus; approved: boolean;
  position: { x: number; y: number };
}
export interface GraphEdge { id: string; from: string; fromPort: string /* 'main' */; to: string; toPort: string /* 'main' */ }
export interface WorkflowGraph { schemaVersion: 2; nodes: GraphNode[]; edges: GraphEdge[] }

export interface Workflow {
  id: string; tenantId: string; namespace: string; folderId: string; slug: string; name: string; description?: string;
  status: LifecycleStatus; enabled: boolean; executionMode: ExecutionMode; concurrency: number; priority: number;
  draftVersionId?: string; publishedVersionId?: string; worktreeJobId?: string;
}
export interface WorkflowExport { format: 'elsync.workflow'; formatVersion: 2; exportedAt: string;
  workflow: Pick<Workflow,'name'|'slug'|'description'|'executionMode'|'concurrency'|'priority'>;
  graph: WorkflowGraph; nodes: Array<{ key: string; version: string }> }   // без секретов
```
- `migrateGraphV1toV2(graph)` — SOURCE-узел + его `TriggerSpec` → TRIGGER-узел с `activation`; `MANUAL`-триггер неявный (у любого триггера доступен ручной запуск); ключи узлов по `NODE_KEY_ALIASES`. Импорт принимает `elsync.routine` v1.
- Идентификаторы: `nodeId ≡ GraphNode.id ≡ NodeInstance.nodeKey` во всех REST/WS.

### 3.5 Запуски и квитанции (`run.ts`)
```ts
export type RunStatus = 'QUEUED' | 'RUNNING' | 'AWAITING_CONFIRM' | 'PAUSED_ALERT' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'ABORTED';
export type StepStatus = 'PENDING' | 'RUNNING' | 'AWAITING_CONFIRM' | 'SUCCEEDED' | 'SKIPPED' | 'FAILED';
export interface WorkflowRunProgress { workflowRunId: string; status: RunStatus; itemsTotal: number | null;
  itemsDone: number; itemsFailed: number; perNode: Record<string, { done: number; failed: number }> }
export interface DeliveryReceipt {
  itemId: string; ref: string;              // локальный путь / 'gdrive:<fileId>' / messageId
  sha256?: string; verified: boolean;       // verified=true только после сверки содержимого в месте доставки
  provider: 'local' | 'gdrive' | 'ui' | 'telegram' | 'whatsapp' | 'device';
  deliveredAt: string;
}
```

### 3.6 Алерты, устройства, агенты, настройки
Без изменений по форме V2 (archive §3.4–3.5) с заменой: `routineId → workflowId`, `AgentJobKind = 'CREATE_WORKFLOW' | 'EDIT_WORKFLOW' | 'EDIT_NODE' | 'CREATE_NODE' | 'ADD_SETTING' | 'CHAT_FILE_WRITE'`, `WorktreeKind = 'WORKFLOW' | 'NODE' | 'SETTING' | 'CHAT'`, `AlertAiDecision` (U03) сохраняется. Path-allowlist — `agentPathAllowlist(kind)` (§12). `CHAT_FILE_WRITE` с V3-11b из чата не создаётся (режима чата больше нет); запись документации/скиллов по просьбе из чата идёт через `agent_instructions` (V3-19), kind и allowlist сохраняются для этого пути.

### 3.7 Чат пульта (`chat.ts`)
```ts
export type ChatScopeType = 'PROJECT' | 'WORKFLOW' | 'NODE';
// V3-11b: режима чата нет — пульт всегда Read-Only («Мозг»); изменения файлов — только «Руки»:
// agent_instructions → git worktree (§16.4). Колонка chat_threads.mode в БД — legacy до V3-28.
export type OutboxStatus = 'QUEUED' | 'COMPLETED' | 'FAILED';
export interface ChatThread { id; tenantId; namespace; title; target: ChatTarget;
  scopeType: ChatScopeType; scopeId?: string; rollingSummary?: string; delegationPolicy?: unknown; createdAt; updatedAt }
export interface ChatAttachment { name: string; mimeType: string; sizeBytes: number; text: string } // V3-11b
export interface ChatMessage { id; tenantId; threadId; role: 'user' | 'assistant' | 'system'; content: string;
  status: OutboxStatus; modelUsed?: string; inputTokens?: number; outputTokens?: number;
  attachments?: ChatAttachment[];                        // только user: ≤ 5 файлов, ≤ 256 КБ текста суммарно
  cards?: ChatCard[];                                    // карточки пульта (§16.3)
  toolCalls?: Array<{ tool: string; tier: 1 | 2 | 3; status: 'ok' | 'error'; durationMs: number }>;
  draftWorkflow?: WorkflowGraph; createdAt }
export type ChatCard =
  | { type: 'workflow'; workflowId: string }
  | { type: 'run'; workflowRunId: string }
  | { type: 'alert'; alertId: string }
  | { type: 'input_request'; requestId: string }
  | { type: 'agent_instruction'; instructionId: string }
  | { type: 'memory_hits'; hits: Array<{ pointId: string; title: string; rawEntryIds: string[] }> };
```
- **Вложения (V3-11b):** композер читает текстовые документы в браузере (md, txt, json, csv, код…) и шлёт
  их в `PostChatMessageRequest.attachments`; сервер хранит их в `chat_messages.attachments` (та же запись
  `INSERT`, «2 записи на сообщение» сохраняются) и передаёт модели **только** через `wrapExternalData()`
  (`source="chat_attachment"`). Бинарные файлы (PDF, изображения, аудио) — через `artifactId` (V3-20) → OCR/STT.
- **Окно контекста (V3-11b):** `ProviderModelInfo.contextWindow` (LM Studio `/api/v0/models`, Gemini
  `inputTokenLimit`), иначе оценка `contextWindowFor(modelId)` из `@elsync/shared/console-core`. Индикатор
  композера = токены последнего ответа (вход + выход) + оценка черновика и вложений; 80 % — жёлтый, 100 % — красный.
  Это подсказка: обрезку делает Sliding Window сервера (`rollingSummary` + 6–9 реплик).

---

## 4. Движок исполнения

### 4.1 Очереди BullMQ
| Очередь | Производитель (main) | Потребитель | Приоритет / лимиты |
|---|---|---|---|
| `workflow_runs` | ручной запуск, триггеры, вебхуки, alert retry | worker | `manual=1`, `alert_retry=2`, `watch/poll/webhook=5`, `schedule=10`, ±2 от `Workflow.priority`; глобально `ENGINE_CONCURRENCY` (4), на сценарий `Workflow.concurrency` (1) через `lock:workflow:<id>` |
| `chat_realtime` | `POST /chat/threads/:id/messages` | worker | приоритет 1, rate limit на тред |
| `ingestion_pipeline` | коннекторы мессенджеров, вебхуки, загрузки | worker | приоритет 5, concurrency `INGEST_CONCURRENCY` (4) |
| `rag_compaction` | порог некомпактированных записей / расписание | worker | приоритет 10, concurrency 1 на `(tenant, namespace, thread)` |
| `agent_worktree` | `POST /agent-instructions`, `POST /agent-jobs` | main | `MAX_ACTIVE_WORKTREES` (5) |
- Все задачи: детерминированный `jobId`, `removeOnComplete`/`removeOnFail` (возраст/количество), `attempts` с backoff. Обход очереди запрещён (кроме юнит-тестов).
- Превью-инстанс: префикс `preview:<jobId>` для `workflow_runs`.

### 4.2 Жизненный цикл запуска
```
QUEUED → RUNNING → (AWAITING_CONFIRM ⇄ RUNNING)* → SUCCEEDED | PARTIAL | FAILED | ABORTED
              └──► PAUSED_ALERT ──(retry | skip_step)──► RUNNING
                               └──(abort_run)───────────► ABORTED
```
1. Worker берёт `{ workflowRunId }`, грузит `WorkflowVersion`, валидирует DAG.
2. Стартовый TRIGGER-узел: `countHint` → `itemsTotal`; `enumerate()` (или батч из watch/webhook) → для каждого root item: дедуп (§5.3) → `RunItem` → прогон по DAG.
3. Узлы исполняются в топологическом порядке; узел получает `input[port][]` — батч items **этого root item**, пришедший по рёбрам `fromPort → toPort`. Выход `NodeOutput[port]` уходит по исходящим рёбрам порта (fan-out — ссылочно).
4. **Fan-in:** узел с несколькими входящими рёбрами ждёт, пока все предки этого root item завершены (выполнены, пропущены или не активированы веткой If); `flow.merge.action` соединяет батчи по `meta.rootItemId`/`pairedItem` (режимы `append` | `zip` | `wait_all`). Неактивированная ветка (пустой порт) не запускает узлы ниже, кроме Merge с `wait_all=false`.
5. Каждый шаг: `RunStep(PENDING→RUNNING)`, вход и выход — `ExecutionSnapshot` (JSON + ссылки `binary`; чтение legacy V2-снапшотов через `fromLegacyPayload`).
6. `contextMode = full_history` → в `ctx` добавляются снапшоты предков по `lineage`.
7. `preserveIncomingKind = true` → DESTINATION обязан доставить тот же `meta.kind` (валидатор графа).
8. Прогресс: `workflow.run.progress` (троттлинг 250 мс) — `itemsDone / itemsTotal` по root items.
9. Итог: все root items успешны → `SUCCEEDED`; часть пропущена → `PARTIAL`; ошибка конфигурации → `FAILED`.

### 4.3 step_confirm, Alert & Resume, Verify-Before-Delete
- `step_confirm`, `confirmScope: first_item | every_item` — без изменений V2.
- Alert & Resume: после `maxAttempts` (3, backoff 2/8/30 с) → `RunStep.FAILED`, `Run.PAUSED_ALERT`, `Alert` со ссылкой на входной снапшот, `deviceId`/`accountId` в тексте; `retry` (+`patchConfig`), `skip_step`, `abort_run`; свободный текст → ИИ-резолвер (`alert_resolver`, `AlertAiDecisionSchema`, `wrapExternalData`). Независимые root items продолжают обработку. Тихое проглатывание ошибок запрещено.
- **Verify-Before-Delete** (`local.folder.trigger.transferMode = 'MOVE_TO_CLOUD'`): локальный файл удаляется только когда **все** DESTINATION ветки вернули `DeliveryReceipt { verified: true, sha256 = sha256 оригинала }`; иначе `TRANSFER_RECEIPT_MISSING` / `TRANSFER_VERIFY_FAILED` → `PAUSED_ALERT`, файл не трогается. Квитанции пишутся в `AuditLog` (`delivery.move_to_cloud`).
- Восстановление: `RunRecoveryService` при старте main переставляет `QUEUED/RUNNING` без живого воркера (продолжение с первого незавершённого шага).

---

## 5. Триггеры, вебхуки, анти-петля, дедупликация

### 5.1 Активация TRIGGER-узлов (только в роли main)
| Узел | Режимы | Реализация |
|---|---|---|
| `local.folder.trigger` | manual, watch, schedule | Chokidar (`awaitWriteFinish 2000/200`, `ignoreInitial`), `ELSYNC_FS_ROOTS`; `transferMode: COPY | MOVE_TO_CLOUD` |
| `gdrive.folder.trigger` | manual, poll, schedule | Drive v3 `changes.list` со `startPageToken` |
| `schedule.cron.trigger` | schedule | BullMQ repeatable; выдаёт 1 item `{ firedAt }` |
| `webhook.http.trigger` | webhook | `GET/POST /webhooks/:namespace/:path` (§5.2); 1 item `{ headers (allowlist), query, body }` |
| `chat.command.trigger` | chat_command | команда в пульте (`/cmd args`) → 1 item `{ command, args, threadId }` |
| `whatsapp.baileys.trigger`, `telegram.teleproto.trigger` | event | Фаза 2: только типизированные контракты; реализация — после V3 (через `ingestion_pipeline`) |
Реактивные события копятся в окне `debounceMs` (5000) → один запуск с пачкой root items; при уже `QUEUED`-запуске того же триггера items добавляются в него. Курсоры — в `trigger_states` по `(workflowVersionId, nodeKey)`, перенос при публикации — правила V2 (archive §6.1 п.4).

### 5.2 Вебхук-шлюз
- Маршрут `/{GET,POST} /webhooks/:namespace/:path` (nginx `location /webhooks/` → server). Проверка: токен триггера в `X-Elsync-Webhook-Token` (хранится SHA-256 в `trigger_states.secretHash`) или HMAC-SHA256 подпись тела `X-Elsync-Signature`; иначе 401. Лимит тела 1 МБ (больше — через `/artifacts/upload`), rate limit на путь.
- Тело — внешние данные: в LLM только через `wrapExternalData`.
- Ответ: `202 { workflowRunId }` (по умолчанию) или `200` с результатом при `respond: 'on_finish'` (таймаут 30 с).

### 5.3 Анти-петля и дедупликация
- Write-ledger (Redis `ledger:<tenant>:<sha256(target)>`, TTL 15 мин), временные файлы `*.elsync-tmp`, Drive `appProperties.elsyncRunId` — как V2.
- `dedupKey = SHA-256(normalizedPathOrId | contentSha256 | sourceOrRunMarker)`, `sourceOrRunMarker = "<workflowId>:<triggerNodeKey>"` (или `workflowRunId` при `reprocess`); уникальность `(tenant_id, namespace, dedup_key)`.
- Для ingestion: `SHA-256(tenantId | namespace | source | externalId | contentHash)` (§7.1).

---

## 6. Песочница QuickJS / WASM (`apps/server/src/sandbox/`)

- Зависимость: `quickjs-emscripten` (чистый WASM, без нативной сборки под Node 24).
- `QuickJsSandboxService.run({ code, items, timeoutMs, memoryMb })` исполняется в **пуле `worker_threads`** (`SANDBOX_THREADS`, default 2), чтобы синхронный eval не блокировал event loop воркера и продление BullMQ-lock.
- Лимиты (жёсткие, не превышаются конфигом узла):
  - память контекста: `runtime.setMemoryLimit(memoryMb * 2^20)`, `memoryMb ≤ 128` (default 64); `setMaxStackSize(1 МБ)`;
  - время: `setInterruptHandler(shouldInterruptAfterDeadline)`, `timeoutMs` default 15 000, max 30 000; страховка — `worker.terminate()` через `timeoutMs + 2000` и пересоздание потока;
  - размер входа/выхода: JSON ≤ 256 КБ на item, ≤ 5 МБ на батч.
- Изоляция: новый runtime+context на вызов; внутрь передаётся только JSON-клон `items.map(i => ({ json: i.json }))` и чистые утилиты (`console.log` → захват ≤ 200 строк, `crypto.sha256`, `dayjs`-подобный `date.format`); нет `fs`, `process`, `env`, сети, таймеров, `require/import`, секретов, `binary`-ссылок.
- Контракт кода: тело функции `(items) => items | Promise` возвращает массив `{ json }` (или `[[...], [...]]` для нескольких портов); результат валидируется `INodeExecutionDataSchema`.
- Ошибки: `SANDBOX_TIMEOUT`, `SANDBOX_OOM`, `SANDBOX_RUNTIME_ERROR { message, line }`, `SANDBOX_INVALID_OUTPUT` → обычный путь Alert & Resume.
- Используется: `code.quickjs.action`, вычисление выражений `{{ $json.field }}` в конфигах узлов, `QuickJS Eval` tool Front-Agent (read-only, без доступа к БД).

---

## 7. Трёхуровневое хранилище и RAG (`apps/server/src/ingestion/`)

```
коннектор / вебхук / чат ──► ingestion_pipeline ──► Tier 1 Transit (RAM / tmpfs)
                                                     │ отсев, дедуп, STT/OCR, wrapExternalData
                                                     ▼
                                                   Tier 2 RawArchive (PostgreSQL, + .md зеркало)
                                                     │ порог N некомпактированных / расписание
                                                     ▼  rag_compaction (Tier 1/2 модель)
                                                   Tier 3 Qdrant elsync_rag_v1 (только сжатые смысловые единицы)
```

### 7.1 Уровень 1 — `TransitIngestionService`
- Вход: `IngestionEnvelope { tenantId, namespace, sourceKind, externalThreadId, externalId, contactHandle?, direction, text?, media?: IBinaryFileRef[], receivedAt }`.
- Отсев **до** записи в БД: пустые пакеты, статусы доставки/прочтения, одиночные эмодзи-реакции, служебные события групп; дубли по `SHA-256(tenantId | namespace | sourceKind | externalId | contentHash)` (Redis SET с TTL 7 дней + уникальный индекс Tier 2).
- Медиа → текст в памяти/`tmpfs`: аудио (`.ogg .opus .mp3 .wav .m4a`) → ai-worker `/stt`; изображения (чеки, сканы, документы) → `/ocr`. Оригинал медиа сохраняется в `ELSYNC_ARTIFACTS_DIR` только если включено `keepOriginals` для источника.
- Весь внешний текст при подаче в LLM — `wrapExternalData({ source: sourceKind, id: externalId })`.
- Метрики: `accepted / dropped{reason} / duplicate` → `ingestion.stats` (WS) и `/lab`.

### 7.2 Уровень 2 — `RawArchiveService`
```prisma
model RawArchiveEntry {   // raw_archive_entries
  id String @id @default(uuid()) ; tenantId String ; namespace String
  sourceKind RawSourceKind            // whatsapp | telegram | chat | webhook | device_log
  externalThreadId String ; externalId String ; contactHandle String? ; contactId String?
  direction MessageDirection          // inbound | outbound | system
  contentText String ; contentHash String ; mediaRefs Json @default("[]")   // IBinaryFileRef[] (file://)
  occurredAt DateTime ; compactedAt DateTime? ; createdAt DateTime @default(now())
  @@unique([tenantId, namespace, sourceKind, externalId])
  @@index([tenantId, namespace, externalThreadId, occurredAt]) @@index([tenantId, compactedAt])
}
model ContactDossier {    // contact_dossiers
  id String @id @default(uuid()) ; tenantId String ; namespace String
  handle String ; displayName String? ; sourceKinds String[]
  summary String? ; facts Json @default("[]")            // KeyFact[]
  lastCompactedAt DateTime? ; updatedAt DateTime @updatedAt
  @@unique([tenantId, namespace, handle])
}
```
- Опциональное Markdown-зеркало `ELSYNC_ARCHIVE_MD_DIR/<namespace>/<thread>.md`; запись через `WriteLedgerService` (иначе `local.folder.trigger` поймает петлю).

### 7.3 Уровень 3 — `RagCompactionService`
- **Инвариант:** сырые реплики мессенджеров/чатов/логов **никогда** не индексируются в Qdrant напрямую (сторож-тест).
- Триггер: `≥ RAG_COMPACT_THRESHOLD` (50) записей с `compactedAt = null` в треде или расписание (раз в 6 ч).
- Модель: профиль `rag_compactor` (Tier 1 Ollama/LM Studio → Tier 2 при сбое валидации), Structured Outputs:
  `{ rollingSummary: string; keyFacts: Array<{ type: 'agreement'|'amount'|'task'|'deadline'|'contact'|'other'; text; amount?; currency?; dueAt?; rawEntryIds: string[] }>; dossierPatch: { summary?; facts? } }`.
- Запись: точки `rolling_summary` и `key_fact` в `elsync_rag_v1` (payload §9.3) + обновление `ContactDossier` + `compactedAt` у исходных записей — в одной транзакции БД (Qdrant upsert идемпотентен по детерминированному `pointId`).
- Поиск Front-Agent: Tier 3 (top-k по `tenant_id` + `namespace` + опц. `contact_id`) → drill-down в Tier 2 по `raw_entry_ids`.

---

## 8. Схема PostgreSQL (дельта V3)

Полная схема V2 — archive §6 (нормативна в части не перечисленного ниже). Все таблицы — `tenant_id` (кроме `tenants`); seed — `tenants.id = 'owner'`.

### 8.1 Переименования (миграция `v3_domain_rename`, только `RENAME`)
| V2 модель / таблица | V3 модель / таблица |
|---|---|
| `Routine` / `routines` | `Workflow` / `workflows` |
| `RoutineVersion` / `routine_versions` | `WorkflowVersion` / `workflow_versions` |
| `ElementDefinition` / `element_definitions` | `NodeDefinition` / `node_definitions` |
| `ElementState` / `element_states` | `NodeState` / `node_states` |
| `PayloadSnapshot` / `payload_snapshots` | `ExecutionSnapshot` / `execution_snapshots` |
| `Trigger` / `triggers` | `TriggerState` / `trigger_states` (курсор, fingerprint, `secretHash`, `enabled` по `(workflowVersionId, nodeKey)`) |
| `Run`, `RunItem`, `RunStep` | `WorkflowRun` / `workflow_runs`, `WorkflowRunItem` / `workflow_run_items`, `WorkflowRunStep` / `workflow_run_steps` |
| колонки `routine_id`, `routine_version_id`, `element_definition_id`, `run_id` | `workflow_id`, `workflow_version_id`, `node_definition_id`, `workflow_run_id` |
| enum `element_kind {SOURCE,MANIPULATOR,RECEIVER}` | `node_kind {TRIGGER,ACTION,DESTINATION}` (`RENAME VALUE`) |
| enum `element_origin` | `node_origin` |
| enum `worktree_kind {ROUTINE,ELEMENT,…}` | `{WORKFLOW,NODE,SETTING,CHAT}` |
| enum `chat_scope_type {PROJECT,ROUTINE,ELEMENT}` | `{PROJECT,WORKFLOW,NODE}` |
| enum `trigger_type` | `{MANUAL,SCHEDULE,FILE_WATCH,DRIVE_CHANGES,WEBHOOK,CHAT_COMMAND,EVENT}` (`CRON→SCHEDULE`, `CALENDAR` — остаётся до V3-28) |

### 8.2 Новые колонки и таблицы
- `namespace text not null default 'default'`: `workflows`, `chat_threads`, `secrets`, `node_definitions`, `raw_archive_entries`, `contact_dossiers` (+ уже есть в `dedup_entries`, `mcp_access_tokens`).
- `node_definitions`: `visibility node_visibility default 'private'`, `expose_api/expose_mcp boolean default false` (встроенные Actions — `true` только явно в манифесте), `mcp_tool_name text null`, `scopes text[] default '{}'`, `input_ports/output_ports jsonb`.
- `chat_messages`: `cards jsonb null`, `tool_calls jsonb null`; `draft_prompt` → `draft_workflow`.
- Новые: `raw_archive_entries`, `contact_dossiers` (§7.2), `ingestion_dedup` не нужна (уникальный индекс Tier 2 + Redis).
- `token_usage.tier smallint null` (есть с U02), `routine_id → workflow_id`.

### 8.3 Data-migration (SQL — только DDL; tenant — Node-транзакцией)
> **Поправка безопасности (утверждено, V3-00G).** `CryptoService` шифрует секреты с AAD = `tenantId:secretId:keyVersion` (`apps/server/src/secrets/crypto.service.ts:25`). Голый `UPDATE secrets SET tenant_id = 'owner'` в SQL-миграции мгновенно делает все GCM-теги невалидными (расшифровка падает до запуска любого Node-скрипта). Поэтому:
> - SQL-миграция `v3_domain_rename` (`prisma migrate deploy`) выполняет **только DDL**: `ALTER TABLE/TYPE … RENAME`, `ALTER TYPE … RENAME VALUE`, `ADD COLUMN … DEFAULT`, индексы. Она **не меняет** `tenant_id` ни в одной таблице (в т.ч. в `secrets`) и не вставляет/удаляет строки `tenants`.
> - Переход `tenant_id: 'local' → 'owner'` выполняет **идемпотентная Node-команда** `pnpm --filter server tenant:migrate-owner [--dry-run]` (по образцу `src/cli/secrets-rotate.ts`) в **одной транзакции PostgreSQL**: вставка `tenants('owner')` → перешифровка каждой записи `secrets` через `CryptoService` (`decrypt(aad = local:<id>:<kv>)` → `encrypt(aad = owner:<id>:<kv>)`, новый случайный IV 12 байт) → `UPDATE … SET tenant_id = 'owner'` во всех таблицах → удаление `tenants('local')` → запись `tenant.migrate_owner` в `AuditLog`. Выводит только счётчики (без значений). Повторный запуск — no-op. Затем — Qdrant (`set_payload` по фильтру `tenant_id = 'local'`).
> - Накат миграции БД — только после отдельного подтверждения пользователя (🔒 V3-05).

1. `tenant_id: 'local' → 'owner'` во всех таблицах — **только** командой `tenant:migrate-owner` (см. выше), не SQL-миграцией; Qdrant — тем же скриптом (`set_payload` по фильтру, `--dry-run`).
2. `workflow_versions.graph`: `migrateGraphV1toV2` (SQL-функция или Node-скрипт миграции Prisma с идемпотентной проверкой `schemaVersion`).
3. `node_definitions.key` и `node_instances.node_definition_id` — по `NODE_KEY_ALIASES` для встроенных узлов.
4. Порядок наката: `pg_dump` → `prisma migrate deploy` (DDL) → `tenant:migrate-owner --dry-run` → `tenant:migrate-owner` → старт сервера.
5. Перед накатом — `pg_dump`; миграция проверяется на копии dev-БД с данными.

---

## 9. Qdrant

### 9.1 Коллекции
| Коллекция | Назначение | Вектор |
|---|---|---|
| `elsync_experience_v1` | Утверждённые промпты/архитектуры сценариев, контракты узлов, `SKILL.md`, итоги `agent_instructions`, решения алертов | dense 768, Cosine |
| `elsync_rag_v1` | Только сжатые единицы Tier 3: `rolling_summary`, `key_fact`, `dossier` | dense 768, Cosine |
Эмбеддинги — ai-worker `/embed` (`multilingual-e5-base`) или Ollama `/api/embed` той же размерности; смена модели = новая коллекция `_v2`.

### 9.2 Мультитенантность
`tenant_id` (keyword, `is_tenant: true`) — обязательный фильтр в каждом запросе; `namespace` обязателен для `elsync_rag_v1`; `device_id`, `account_id`, `contact_id` — keyword-индексы. HNSW `payload_m: 16`, `m: 0`.

### 9.3 Payload `elsync_rag_v1`
```ts
{ tenant_id: string; namespace: string; kind: 'rolling_summary' | 'key_fact' | 'dossier';
  source_kind: 'whatsapp' | 'telegram' | 'chat' | 'webhook' | 'device_log';
  thread_id?: string; contact_id?: string; raw_entry_ids: string[];   // обязательная обратная ссылка в Tier 2
  text: string; fact_type?: string; amount?: number; currency?: string; due_at?: string;
  period_from: string; period_to: string; lang: 'ru' | 'en'; created_at: string }
```
`elsync_experience_v1` — payload V2 (archive §7.3) с `kind: 'workflow_prompt' | 'workflow_architecture' | 'node_description' | 'setting_recipe' | 'alert_resolution' | 'instruction_result'`.

---

## 10. REST API и MCP

База `/api/v1`, ошибки `{ error: { code, message, details? } }`, DTO — Zod из `@elsync/shared`, политика доступа на каждом роуте (`@RequireAction`), роли/действия — archive §8.1 (`scope: 'workflow:<id>'`).

### 10.1 Эндпоинты V3 (новое и переименованное)
| Метод и путь | Действие | Тикет | Назначение |
|---|---|---|---|
| `GET /health` | — | — | + `components.workers`, `processRole` |
| `GET /folders/tree` | view | V3-06 | Папки со сценариями |
| `GET/POST /workflows` · `GET/PATCH /workflows/:id` | view / edit | V3-06 | CRUD, `enabled`, `executionMode`, `concurrency`, `priority` |
| `PUT /workflows/:id/draft-graph` | edit | V3-06 | Граф v2, валидация DAG/портов/схем |
| `GET /workflows/:id/versions[/:v]` · `GET /workflows/:id/export` · `POST /workflows/import` · `POST /workflows/:id/clone` · `POST /workflows/:id/archive` | view / edit | V3-06 | Как V2 (импорт принимает v1) |
| `POST /workflows/:id/runs` · `GET /runs` · `GET /runs/:id[/steps]` · `GET /runs/:id/snapshots/:id` · `POST /runs/:id/cancel` · `POST /runs/:id/steps/:stepId/confirm` | run / view | V3-06 | Снапшоты — `INodeExecutionData[]` (json ≤ 16 КБ в ответе, `truncated`) |
| `GET /nodes?kind=&status=` · `GET /nodes/:key/versions/:v` | view | V3-06 | Каталог `NodeManifest` |
| `POST /actions/:slug/invoke` | run (+ `exposure.asApi`) | V3-20 | `{ version?, config, items: [{ json }] \| artifactIds }` → `{ invocationId, outputs: NodeOutput, durationMs }` или `{ jobId }` для `async_job` |
| `GET /jobs/:jobId` | view | V3-20 | Статус `async_job` |
| `POST /artifacts/upload` | run / mcp-token | V3-20 | multipart → `{ artifactId, sha256, sizeBytes }` в песочнице `tenantId + namespace` |
| `POST /sandbox/eval` | edit | V3-16 | «Проверить код» в инспекторе: `{ code, items }` → результат/ошибка/время |
| `GET/PUT /token-budgets` | view / admin | V3-17 | 80 % / 100 % |
| `GET/POST /agent-instructions` | view / edit | V3-19 | DB-First → `agent_worktree` |
| `GET /archive/threads` · `GET /archive/threads/:id/entries` · `GET /archive/contacts[/:id]` | view | V3-23 | Tier 2 + досье |
| `GET /memory/search?query=&namespace=&contactId=` | view | V3-25 | Tier 3 → `raw_entry_ids` |
| `GET/POST /webhooks/:namespace/:path` | токен вебхука | V3-15 | Вне `/api/v1`, §5.2 |
Остальное (папки, алерты, агентские задачи, user-input, превью, MCP-токены, чат, настройки, провайдеры, модели, usage, интеграции, STT, устройства, ФС) — archive §8.2 с заменой `routine → workflow`, `element → node`. На переходе `/routines/*`, `/elements/*`, `/manipulators/*` — алиасы с заголовком `Deprecation` (удаляются в V3-28).

### 10.2 MCP
- stdio `elsync-mcp` (как V2) + `--node <key>` (ex-`--element`); инструменты `get_job_context`, `search_experience`, `update_workflow_graph`, `ask_user`, `define_setting`, `run_preview`, `report_progress`, `delegate`, `node__<key>`.
- Streamable HTTP: `POST /api/mcp/streamable-http` (все опубликованные Actions с `exposure.asMcp`, доступные токену) и `POST /api/mcp/tools/:slug` (ровно один инструмент). Scoped Bearer-токен (`mcp_access_tokens`: SHA-256, `tenantId`, `namespace`, `scopes`, `nodeKeys`); чужой namespace/slug → 403.
- Каждый вызов → `TokenUsage` (+`invocationId`) и `AuditLog`.

### 10.3 Правило артефактов для внешних клиентов
REST/MCP-вызов с `binary.*.uri` или любым `file://` → `403 ARTIFACT_PATH_FORBIDDEN`. Разрешено: inline `json` (≤ 256 КБ) или `artifactId` из `/artifacts/upload` того же `tenantId + namespace`; сервер сам превращает `artifactId` в `IBinaryFileRef`.

---

## 11. WebSocket-события (Socket.IO, `/realtime`)

Комнаты: `tenant:<id>`, `workflow:<id>`, `run:<id>`, `job:<id>`, `chat:<threadId>`. Конверт `{ type, ts, tenantId, data }`, карта `RealtimeEvents`. Доставка из воркеров и превью — `@socket.io/redis-adapter`.

| Событие | Комната | `data` |
|---|---|---|
| `core.status` | tenant | `{ status, processRole, components: { db, redis, qdrant, aiWorker, workers: { alive, busy } } }` |
| `tree.changed` | tenant | `{ folderId?, workflowId? }` |
| `workflow.updated` · `workflow.graph.updated` | workflow | `{ workflowId, status, enabled, … }` / `{ workflowId, versionId, graph }` |
| `workflow.run.queued/started/finished` · `workflow.run.progress` | workflow, run | `WorkflowRunProgress` (250 мс) |
| `workflow.run.step.updated` · `workflow.run.step.awaiting_confirm` | run | `{ workflowRunId, stepId, nodeId, rootItemId, status, attempt, error? }` |
| `alert.created/updated` | tenant | `Alert` |
| `chat.message` | chat | `ChatMessage` (INSERT QUEUED и финальный UPDATE) |
| `chat.stream.delta` | chat | `{ messageId, seq, delta }` — только RAM |
| `chat.tool_call` | chat | `{ messageId, tool, tier, status, durationMs }` — плашки субагентов |
| `agent.job.status` · `agent.message` · `agent.stream.delta` · `agent.input_request` · `agent.gates.result` · `agent.publish.progress` | job | Как V2 |
| `budget.warning` · `budget.exceeded` | tenant | `{ scope, scopeId?, ratio, action }` |
| `ingestion.stats` | tenant | `{ accepted, dropped: Record<reason, n>, duplicate }` (троттлинг 2 с) |
| `usage.updated` · `server.restarting` | tenant | Как V2 |
Команды — только REST; WS — только доставка.

---

## 12. Агентская оркестрация (git worktree)

Схема V2 (archive §10.1–10.6) сохраняется: «Мозг» (пульт, Read-Only) → `agent_instructions` (DB-First, 2 записи) → `agent_worktree` → `WorktreeService` + Claude CLI / Gemini CLI в `cwd = worktree` → гейты → DEMO → ручное «Опубликовать» → `merge --no-ff` → `SKILL.md` → Qdrant → рестарт (код 75) → cleanup.
- Ветки: `feat/workflow-<slug>`, `feat/node-<key>`, `feat/setting-<key>`, `feat/chat-<slug>`; каталог `$ELSYNC_WORKTREES_DIR/<kind>-<slug>`.
- Path-allowlist (`agentPathAllowlist(kind)`): `apps/server/src/nodes/**`, `apps/web/src/app/nodes/**`, `packages/shared/src/nodes/**`, `config/settings/definitions/**`, `apps/web/src/assets/i18n/**`, `.claude/skills/workflows/**` + тесты к ним; `CHAT_FILE_WRITE` — `.claude/skills/**`, `docs/**`, `README.md`, `reports/**`. Остальное — `CONFIRM` с диффом.
- Гейты: build + typecheck + test, allowlist, без миграций/`docker/**`/`scripts/**`/`.env*`, сканер секретов; при поломке `main` после merge — авто-`git revert -m 1` + Alert.
- **CLI-оркестраторы (V3-11c):** Claude CLI и Gemini CLI — равноправные агенты `cli_agents`, оба находятся на `PATH` автоматически (путь сохраняется постоянный: временный `fnm_multishells/<pid>` разворачивается в каталог установки). Gemini CLI (≥ 0.70): `-p`, `-o stream-json` (`init` / `message` с `delta` / `tool_use` / `tool_result` / `result.stats` → `token_usage` `GEMINI`/`gemini_cli`, Tier 3), `-m <модель>`, продолжение — `--resume latest` (сессия своего worktree). Безопасность — зеркало Claude: правки `--approval-mode auto_edit`, shell — только allowlist через Policy Engine (`.elsync/gemini-policy.toml`; в headless `ask_user` = deny), запрет `git push/reset/checkout main`, `rm -rf`, чтения `.env*`/`secrets/**` и веб-инструментов; MCP-шлюз elsync — `.gemini/settings.json` (JOB-токен, `trust`, `--allowed-mcp-server-names elsync`), каталог исключён из git; правила задачи — преамбулой к промпту (`GEMINI_SYSTEM_MD` заменил бы системный промпт целиком). Read-only чат — `--approval-mode plan`, без MCP. Авторизация: вход через аккаунт Google (Code Assist для физлиц) Google больше не поддерживает → режим «API-ключ» (`GEMINI_API_KEY`); «локальная модель» — только у Claude CLI.
- **Адресат «Отдать CLI-оркестратору» (V3-11c)** — тот, кто выбран в списке моделей пульта (`orchestratorForChatTarget`, `@elsync/shared/orchestrator`): CLI-агент → он же; модель Anthropic → Claude CLI `--model`; модель Gemini → Gemini CLI `-m`; локальная модель LM Studio / Ollama → Claude CLI на этой модели (`localProviderId` в запросе и `AgentPrompt.model`, без смены `authMode` агента; сервер проверяет: включённый LM Studio / Ollama, иначе 400 `LOCAL_PROVIDER_INVALID`); OpenAI-совместимые API CLI не запускают — кнопка неактивна с подсказкой. На кнопке и в карточке — адресат (`claude_cli · qwen2.5-coder`).
- Скиллы core: `workflow-builder`, `node-author` (Action — MCP-ready: одна реализация для graph/api/mcp, `exposure` opt-in, тесты во всех трёх `ctx.invocation`), `settings-extender`, `delegation`. SKILL.md сценария — `.claude/skills/workflows/<slug>/SKILL.md` (шаблон archive §10.8, словарь V3).

---

## 13. LLM Gateway, бюджеты, 3-уровневое делегирование

- `LlmGatewayService.complete({ purpose, messages, schema?, workflowId?, workflowRunId?, nodeId?, tier? })` → `ModelProfile(purpose)`: primary → fallbacks (429/5xx/timeout/refusal/невалидный JSON).
- Адаптеры: **Anthropic** (Messages + `count_tokens` + `cache_control` системной базы), **Gemini** — только **Interactions API** (`generateContent` запрещён), **Ollama** (`/api/chat` с `format`, `/api/embed`), **LM Studio / OpenAI-compat** (автообнаружение, подключение в 1 клик — U01-LM), **Claude CLI на локальной модели** (как в `ac03cd3`).
- Профили (`purpose`): `workflow_build`, `node_runtime`, `alert_resolver`, `chat_front_agent`, `rag_compactor`, `subagent_tier1`, `subagent_tier2`; modelId не хардкодится, только из списка провайдера.
- `TokenBudgetService`: scope `job | session | daily`; до вызова — прогноз (`count_tokens`/эвристика), после — факт; 80 % → `budget.warning`; 100 % → `onLimitAction = pause` (карточка подтверждения в пульте) | `fallback_local` (Ollama/LM Studio).
- **Tier 1** (Ollama/LM Studio, $0): сводки, `rollingSummary`, компакция RAG, JSON/MD форматирование, эмбеддинги, разбор типовых алертов. **Tier 2** (Gemini Flash, Claude Haiku): срезы кода, тесты, схемы, i18n/доки. **Tier 3** (Claude CLI / флагманы): архитектура, кросс-файловые правки, приёмка. Автоэскалация при сбое валидации/тестов; каждый вызов — `TokenUsage { tier, provider, model, workflowId|jobId|agentInstructionId, tokens, costUsd }`.
- **Sliding Window чата:** системный контракт (Prompt Caching) + `rollingSummary` + последние 6–10 реплик + топ-3 из Qdrant (experience/RAG по контексту `scopeType`).

---

## 14. ai-worker (Python 3.12, FastAPI)
| Эндпоинт | Вход | Выход |
|---|---|---|
| `GET /health` | — | `{ status, stt, embed, ocr: { engine, loaded } }` |
| `POST /stt` | multipart аудио (webm/ogg/opus/wav/mp3/m4a), `language?` | `{ text, language, durationSec, segments? }` |
| `POST /embed` | `{ texts ≤ 64, mode: 'query'|'passage' }` | `{ vectors, model, dim: 768 }` |
| `POST /ocr` (V3-21) | multipart изображение (jpeg/png/webp/heic→jpeg, ≤ 15 МБ, ≤ 40 Мп) | `{ text, lines: [{ text, confidence, box }], durationMs, engine }` |
- OCR: `rapidocr-onnxruntime` (CPU, ONNX, ru+en); модели в томе `ai-models`; файл только в `tmpfs`, удаляется сразу; тексты не логируются; `mypy --strict`, `pytest`, `ruff`.
- Доступ — только сеть docker + `127.0.0.1`, заголовок `AI_WORKER_TOKEN`.

---

## 15. Безопасность
- **Сеть:** PostgreSQL, Redis, Qdrant, ai-worker, worker — только `127.0.0.1` / внутренняя сеть; web/API — `127.0.0.1` по умолчанию, наружу только Tailscale/SSH или явный `ELSYNC_BIND_HOST` (WARN + баннер). Вебхуки наружу — только через Tailscale Funnel/туннель по явному решению владельца.
- **Секреты:** AES-256-GCM (`CryptoService`), IV 12 байт на запись, AAD `tenantId:secretId:keyVersion`, мастер-ключ из `ELSYNC_MASTER_KEY`, ротация `secrets:rotate`; API отдаёт только `SecretMeta`; `SecretValue.toJSON() = "[REDACTED]"`. Смена tenant `local → owner` **перешифровывает** секреты (AAD содержит `tenantId`): миграция V3-05 делает это через `CryptoService` в том же процессе, что и ротация (без вывода значений).
- **Логи:** pino redact + `SecretScrubber`; тела LLM-запросов — только debug и без секретов.
- **Prompt-инъекции:** любой внешний текст (файлы, мессенджеры, вебхуки, OCR, STT, письма) → `wrapExternalData()`; runtime-LLM узлы без инструментов, ответы — Structured Outputs + Zod.
- **Песочница:** только QuickJS WASM с лимитами §6; `eval`/`new Function`/`vm` в Node для пользовательского кода запрещены.
- **MCP/API:** scoped Bearer (SHA-256), opt-in `exposure`, запрет `file://` извне, учёт в `token_usage`.
- **Агенты:** `cwd = worktree`, allowlist инструментов и env (`ELSYNC_MASTER_KEY`, `DATABASE_URL` вырезаны; на macOS сохраняются `USER/LOGNAME/TMPDIR/LANG`), секреты только `secret://<id>`.
- **Google:** `drive.file` + PKCE; расширение скоупов — только с подтверждения OWNER (archive §13.5).
- **Права:** все контроллеры под `AuthGuard` + `UserRoleGuard`, `@RequireAction` на каждом роуте (Фазы 1–3 — `LOCAL_OWNER`).

---

## 16. UI/UX: Chat-First пульт и вторичный холст

Angular 22 Standalone + Signals (`signal`, `computed`, `linkedSignal`, `input()`, `output()`), `OnPush`, `@if/@for/@switch`, Tailwind v4 + дизайн-токены (archive §14.1, тёмная тема, непрозрачные оверлеи `var(--el-bg-overlay)`), Material MDC, `@ngx-translate` RU (default) / EN с тестом паритета.

### 16.1 Навигация
| Маршрут | Экран |
|---|---|
| `''` | **Обзор** `OverviewPageComponent` (V3-11a): внимание, счётчики, сценарии; чат — в пульте-«телефоне» справа (общий, `PROJECT`) |
| `/workflows/:id` | Полноэкранный холст (режим отладки) |
| `/archive` | «Архив и Память» (Tier 2 ленты, досье, факты Tier 3) |
| `/alerts`, `/devices`, `/settings`, `/jobs/:id` | Как V2 (из навигатора) |
| `/lab` | Dev-only галерея состояний (UI-First) |

**Левая панель (V3-11b):** пункты с SVG-иконкой **и подписью** (Обзор, Сценарии, Алерты, Устройства, Архив,
Настройки) + подсказка-описание; панель сворачивается в рейку «иконка + короткая подпись» (выбор — в
`localStorage`), по умолчанию развёрнута с 1024 px. У «Сценариев» — шеврон дерева папок. Mobile — нижняя навигация
с теми же иконками.

**Где живут действия (V3-11b, best practice n8n / Figma / Linear):** верхняя панель — только статус системы и
глобальные переключатели (ядро, Queue Mode, tenant, устройства, алерты, бюджет, «Пульт», язык; в `pnpm dev:ui` —
бейдж «Демо-данные»). Действия над сущностью — рядом с сущностью:
| Действие | Место |
|---|---|
| Каталог узлов (Триггеры / Действия / Доставка) | редактор сценария: кнопка «+ Узел» (диалог-каталог с вкладками и поиском), клавиша `/` |
| Создать узел по описанию, переименовать, **экспорт JSON** | меню «⋯» в заголовке сценария (экспорт — ещё и в контекстном меню дерева) |
| Новый сценарий, новая папка, **импорт из файла**, каталог | раздел «Сценарии»: кнопка «+ Создать сценарий» и меню «⋯» рядом |

> **V3-11a:** чат и пульт объединены в **пульт-«телефон»** справа (§16.7). Схема ниже — исходная
> раскладка V3-09: статусная полоса без селектора контекста и модели (они внутри «телефона»),
> лента и split-view работают так же.

### 16.2 Пульт
```
┌───────────────────────────────────────────────────────────────────────────────────────────────┐
│ ● Ядро · main ● workers 2 ● │ 📱 3 устройства │ ⚠ 2 алерта │ ▮▮▮▯ 62% бюджета │ Контекст: Проект ▾ │ Claude Sonnet ▾ │
├──────┬────────────────────────────────────────────────────────────┬───────────────────────────┤
│ ☰    │  Вы: прогони «Ч/б фото» по новой папке                     │  (split-view 50%,          │
│ 💬   │  ┌ Сценарий «Ч/б фото»  PUBLISHED  ● вкл   ▶  ⧉  ⤢ ┐      │   по клику на карточку)    │
│ ⚙︎    │  └ последний запуск 100/100 ✓ · 2 мин назад       ┘      │  [Drive ▸] → [Ч/б] → [Drive]│
│ 🗂    │  [OCR · Tier 1 $0] [RAG · Tier 3] [QuickJS · 12 мс]        │   87/100   87/100   86/100 │
│ 📚   │  Ассистент: запуск #482 поставлен, 87 / 100…▌               │  журнал шагов · items[]   │
│      │  ┌ ⚠ Алерт: Drive 403 · device server · google:me  ┐       │                           │
│      │  └ [Повторить] [Пропустить] [Прервать] [ответить…] ┘       │                           │
│      ├────────────────────────────────────────────────────────────┤                           │
│      │ [📎] Напишите или скажите…                       [🎙] [➤]  │                           │
└──────┴────────────────────────────────────────────────────────────┴───────────────────────────┘
```
- **Статусная полоса:** здоровье ядра и воркеров (`core.status`), устройства, открытые алерты (клик → карточки в ленте), индикатор `TokenBudget`, селектор контекста `PROJECT / WORKFLOW / NODE`, горячий переключатель модели/провайдера (история треда едина, у реплик бейдж `modelUsed`).
- **Композер (V3-11b, как в Gemini / Claude):** одно скруглённое поле — сверху чипы вложений, растущий textarea,
  снизу панель `[+ документ] [Модель ▾] … [◔ контекст %] [🎙] [↑]`. «Модель ▾» — чип с меню по группам
  **Локальные / Облачные / CLI-агенты** (имя модели, источник, окно контекста, ✓ у выбранной) и пунктом
  «Подключить модели…» (экран провайдеров в пульте). Переключателя «Общение / Создание файлов» нет.
- **Лента:** DB-First отправка (INSERT QUEUED → `chat_realtime` → `chat.stream.delta` в RAM → один UPDATE), 🎙 (`/stt`), 📎 (артефакт → OCR/STT по типу). Реализовано в V3-18: `POST` возвращает реплику `QUEUED`, один ответ на тред за раз (409 `CHAT_THREAD_BUSY`); окно — 6–9 последних завершённых реплик, более ранние покрыты `rollingSummary` (шаг 4, профиль `subagent_tier1`).
- **Mobile (≤ 640 px):** навигатор — нижняя панель, split-view — полноэкранный лист поверх ленты.

### 16.3 Карточки ленты (`ChatCard`)
`workflow` (статус, `enabled`, ▶, клон, ⤢), `run` (живой прогресс), `alert` (кнопки + свободный ответ → ИИ-резолвер), `input_request` (QR WhatsApp, выбор папки/Drive Picker, секрет — маскированно и отдельным эндпоинтом, дифф, CONFIRM), `agent_instruction` (компактный виджет гейтов, «Опубликовать в main»), `memory_hits` (факты Tier 3 с «показать оригинал» → Tier 2).

### 16.4 Три роли агентов
| Роль | Где работает | Что видно в UI |
|---|---|---|
| **Front-Agent** | `chat_realtime` (профиль `chat_front_agent`), инструменты read-only: список/запуск сценариев, статус устройств, поиск RAG/опыта, черновик `WorkflowGraph` | Обычные ответы + карточки |
| **Sub-Agents** (`SubagentRouterService`) | Tier 1/2: OCR, STT, RAG Search, QuickJS Eval, сводки | Микро-плашки `инструмент · Tier N · $` |
| **CLI-Orchestrators** (Claude CLI / Gemini CLI) | `agent_worktree`, **только** кодогенерация новых Trigger/Action/Destination и правки сценариев в worktree | Карточка `agent_instruction` с гейтами и публикацией |

### 16.5 Вторичный холст `WorkflowGraphDrawer`
`@foblex/flow`: DAG `Triggers → Actions → Destinations`, порты (`true/false`, входы Merge), live-бейджи статусов и `done/total`, журнал шагов с инспекцией `INodeExecutionData[]`, тумблер `enabled`, клон, Schema-Driven инспектор узла (`uiSchema` Уровень 1 + слоты Уровня 2 + блок `exposure: asMcp / asApi / visibility`), редактор кода для `code.quickjs.action` с «▶ Проверить».

### 16.6 Локализация
Термины UI: «Сценарии», «Триггеры», «Действия / Инструменты», «Доставка», «Пульт управления», «Архив и Память», «Узел». Тест-сторож запрещает старые термины в значениях `ru.json`/`en.json`.

### 16.7 Пульт-«телефон» (V3-11a)
Чат и пульт — одно целое: правая колонка в виде iPhone (корпус, Dynamic Island, строка статуса).
```
┌──────┬──────────────────────────────────────────────┬─────────────────────┐
│ ◎    │ Обзор / Сценарий / Настройки …               │ ╭─────────────────╮ │
│ ⛓    │ (экран системы)                              │ │09:30 ▬▬▬ ● elsync│ │
│ 🗄    │   клик по узлу WhatsApp на холсте ──────────▶│ │[Чат][WhatsApp ×]│ │
│ ⚠    │                                              │ │● Сценарий · Узел │ │
│ 📱   │                                              │ │  QR / настройки  │ │
│ ⚙    │                                              │ │  или лента чата  │ │
│      │                                              │ │[+][модель▾] ◔🎙↑│ │
└──────┴──────────────────────────────────────────────┴─╰─────────────────╯─┘
```
- **Контекст из навигации:** `consoleContextFromUrl(url)` → `ConsoleContext { surface, scopeType, workflowId?, nodeId?, section?, entityId?, deviceId? }` (`@elsync/shared`); выбор узла на холсте сужает до `NODE`. Контекст уходит в `POST /chat/threads/:id/messages` (`context`, опционально) и попадает в промпт Read-Only ассистента (`consoleContext` в обёрнутом `project_context`); права и тред от него не меняются. Ручного селектора контекста нет.
- **Тред по контексту:** у каждого ключа `consoleContextKey` (`project:<surface>`, `workflow:<id>`, `node:<id>:<node>`) — свой последний диалог (выбор хранится в `localStorage`, это UI-предпочтение); на «Обзоре» — общий диалог. «☰ Диалоги» — список сохранённых диалогов (сначала — текущего сценария).
- **Вкладки-экраны `ConsoleScreen`:** `chat` (всегда первая), `node` (подключение: QR мессенджера, URL/curl вебхука, проверка QuickJS + настройки узла только на чтение), `settings` (раздел настроек + «Добавить настройку»), `data` (снапшот шага или inline-батч `INodeExecutionData[]` — ответы Action/MCP). Не больше 4 вкладок кроме чата — старые вытесняются.
- **Ассистент предлагает экран:** структурированный ответ может содержать `openScreen { kind: 'settings', section }` → карточка `ChatCard { type: 'screen' }` («Открыть настройки: Провайдеры»). Экраны с id сущностей из ответа модели не принимаются.
- **Модели — только реально подключённые** (`ConnectedModelsService`): включённые провайдеры, чей `/models` ответил сейчас; без эмбеддингов/STT/rerank (`isChatCapableModelId`); CLI-агенты без проваленной проверки. Цель старого треда, которой больше нет, показывается «— недоступна», отправка запрещена.
- **Автообнаружение локальных серверов (V3-11b):** баннер «Найден LM Studio / Ollama → Подключить» создаёт провайдера (`POST /providers`), после чего его модели сразу появляются в группе «Локальные». В стенде `pnpm dev:ui` провайдеры и модели — фикстуры (бейдж «Демо-данные» в верхней панели); мок повторяет то же поведение (подключение добавляет провайдера, у локальных — свои модели).
- **Раскладка:** ≥ 1280 px — закреплённая колонка; 640–1280 px — выезжает поверх (кнопка «Пульт» в верхней панели); ≤ 640 px — во весь экран без корпуса (кнопка «Пульт» в нижней навигации). Пульт и экраны грузятся лениво (`@defer`), начальный бандл тянет только `@elsync/shared/console-core` (без Zod).
- **Устройства-пульты (задел):** хост пульта — `ConsoleHostKind = web_panel | device`; команды `ConsoleRemoteCommand` (`open_screen`, `set_context`) веб-панель исполняет локально (`PhoneConsoleService.execute`), устройство (личный телефон как пульт/точка запуска) получит их событием `console.command` в комнате `device:<id>` — транспорт и авторизация устройства — отдельный тикет.

---

## 17. Деплой (дельта к archive §15)
- `docker/docker-compose.yml`: сервис `worker` (тот же образ, `ELSYNC_PROCESS_ROLE=worker`, без `ports`, `depends_on` postgres/redis/qdrant healthy, тома `artifacts`, `cache`, tmpfs `/tmp`); `server` — `ELSYNC_PROCESS_ROLE=main`. Масштабирование: `docker compose up -d --scale worker=N`.
- nginx: `location /webhooks/` → `server:3000` (лимит тела 1 МБ).
- ai-worker: модели OCR в томе `ai-models`.
- Рестарт после публикации (код 75) перезапускает и `worker` (`deploy.sh` / entrypoint по `.elsync/built-commit`).
- bootstrap/deploy/бэкапы — без изменений.

---

## 18. Допущения и открытые вопросы
1. **UI-First** переносит оболочку пульта (V3-09…11) сразу после Фазы 1 — ждёт утверждения.
2. `meta.kind` добавлен в `INodeExecutionData.meta` сверх директивы — нужен для `preserveIncomingKind` и UI.
3. `meta.rootItemId` добавлен — единица прогресса и ключ join для Merge.
4. `agent_worktree` потребляется в роли `main`, не `worker` (репозиторий, `lock:git`, превью).
5. Смена `tenantId` требует перешифровки секретов (AAD) — делается в миграции V3-05 штатным `CryptoService`.
6. WhatsApp/Telegram в V3 — только типизированные контракты триггеров/доставок и путь через `ingestion_pipeline`; живые коннекторы (Baileys/`teleproto`) — отдельные тикеты после V3.
7. Вебхуки из интернета — только по явному решению (Tailscale Funnel), по умолчанию доступны в LAN/Tailscale.
