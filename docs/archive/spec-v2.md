> **Архив (спецификация V2).** Заменено V3: [docs/spec.md](../spec.md), [docs/v3-refactor-plan.md](../v3-refactor-plan.md). Нормативно только там, где V3-спека явно ссылается на этот файл.

# elsync — спецификация (v2, эволюция существующей базы)

Статус: рабочая база Phase 1 (T01–T10 + §18.1–18.2) развёрнута; ниже описана целевая архитектура V2 (см. также [docs/upgrade-plan.md](./upgrade-plan.md)). Дата: 2026-11-29.
Правила и запреты — `.agents/rules/elsync-core.md`. Этот документ описывает **что** строим; правила — **как**.

## Содержание
1. Обзор и глоссарий
2. Архитектура и компоненты
3. Контракты `@elsync/shared`
4. Движок выполнения
5. Триггеры, анти-петля, дедупликация
6. Схема PostgreSQL (Prisma)
7. Qdrant
8. REST API
9. WebSocket-события (Socket.IO)
10. Агентская оркестрация: Claude CLI, MCP-шлюз, git worktree, превью
11. ИИ-провайдеры, модели, учёт токенов
12. ai-worker (Faster-Whisper, эмбеддинги)
13. Безопасность
14. UI/UX: экраны и дизайн-токены
15. Деплой: docker-compose, bootstrap, deploy
16. План Фазы 1 — тикеты (чекбоксы)
17. Допущения, риски, открытые вопросы

---

## 1. Обзор и глоссарий

elsync — локальный серверный оркестратор: пользователь описывает рутину текстом/голосом, агент (Claude CLI) собирает её в изолированном git worktree, пользователь тестирует DEMO-версию, затем публикует (merge в `main`).

| Термин | Значение |
|---|---|
| **Routine** (рутина) | Именованный граф обработки данных в папке. Имеет версии графа и статус. |
| **RoutineVersion** | Неизменяемый снимок графа (узлы + рёбра + триггеры). Запуск всегда привязан к версии. |
| **ElementDefinition** | Элемент каталога: тип (`SOURCE`/`MANIPULATOR`/`RECEIVER`), код-реализация, JSON-схема настроек. |
| **NodeInstance** | Экземпляр элемента внутри конкретной версии рутины: свои `config`, `contextMode`, связи. |
| **Run** | Один запуск версии рутины. Содержит items (единицы данных от источника) и steps. |
| **Item** | Единица данных, порождённая источником (файл, сообщение…). Прогресс = items done / items total. |
| **Step** | Обработка одного item одним узлом (`RunStep`). |
| **Worktree job** | Агентская задача (создать/изменить рутину, элемент, настройку) в отдельной git-ветке. |
| **Preview instance** | Процесс сервера, запущенный из worktree на временном порту, исполняющий DEMO-код. |
| **Namespace** | Логическая область изоляции внутри tenant (по умолчанию `routine:<routineId>`); участвует в дедупликации и Qdrant. |

Фаза 1 — один tenant (`local`), один пользователь `OWNER`, логин отключён.

---

## 2. Архитектура и компоненты

```
                     ┌──────────────────────── Linux-сервер ────────────────────────┐
 Браузер ──(127.0.0.1 / Tailscale)──► web (nginx, Angular SPA) ──/api,/socket.io──► server (NestJS)
                     │                                                    │  │  │  │
                     │      ┌─────────────────────────────────────────────┘  │  │  └──► Claude CLI / Gemini CLI (child processes, cwd = worktree)
                     │      ▼                                                │  │           └─► MCP-шлюз elsync (stdio) → ask_user, store_secret, search_experience…
                     │  PostgreSQL+pgvector   Redis (BullMQ, pub/sub)        │  └──► preview instances (node из worktree, 127.0.0.1:4100–4199)
                     │                                                      ▼
                     │                                   Qdrant          ai-worker (FastAPI: /stt, /embed)
                     └─────────────────────────────────────────────────────────────────┘
                                 Внешние: Google Drive API v3, Anthropic, Gemini, Ollama (LAN)
```

### 2.1 Монорепозиторий
```
elsync/
├─ apps/
│  ├─ server/            NestJS: src/{app,engine,triggers,elements,routines,secrets,settings,agents,worktrees,usage,realtime,devices,alerts,integrations/google,auth,common}
│  │  ├─ prisma/         schema.prisma, migrations/, seed.ts
│  │  └─ test/           интеграционные тесты (реальные pg/redis)
│  ├─ web/               Angular 20+: src/app/{core,layout,canvas,routines,wizard,elements,settings,alerts,devices,shared}, assets/i18n/{ru,en}.json
│  └─ ai-worker/         Python 3.12: app/{main.py,stt.py,embed.py}, tests/, pyproject.toml
├─ packages/shared/      @elsync/shared: src/{payload,origin,routine,element,run,alert,device,agent,settings,realtime,api}.ts (+ Zod)
├─ config/settings/definitions/   *.json — декларативные определения полей настроек (саморасширение)
├─ .claude/skills/core/           системные скиллы оркестрации
├─ .claude/skills/routines/       генерируемые SKILL.md опубликованных рутин
├─ .agents/rules/elsync-core.md
├─ docker/{docker-compose.yml, server.Dockerfile, web.Dockerfile, ai-worker.Dockerfile, nginx.conf}
├─ scripts/{bootstrap.sh, deploy.sh, docker-entrypoint-server.sh}
└─ docs/spec.md
```

### 2.2 Модули сервера (NestJS)
| Модуль | Ответственность |
|---|---|
| `auth` | `AuthGuard` (режимы `LOCAL_OWNER` / `GOOGLE_OAUTH`), `UserRoleGuard`, `@RequireAction()` / `@RequireOwner()` / `@Authenticated()` / `@Public()`, `OriginContextInterceptor`, `GET /me` |
| `routines` | Папки, рутины, версии графа, валидация DAG, экспорт/импорт |
| `elements` | Реестр реализаций (`ElementRegistry`), каталог `ElementDefinition`, встроенные элементы, `ElementInvoker` — вызов манипулятора вне графа (REST `invoke`, MCP, §3.2.1) |
| `engine` | BullMQ-очередь `runs`, `RunExecutor`, step_confirm, Alert & Resume, прогресс |
| `triggers` | manual, cron, file-watch (Chokidar), drive-changes (polling), write-ledger, дедуп |
| `secrets` | `CryptoService` (AES-256-GCM, ротация ключей), `SecretsService`, `SecretValue`, CLI `secrets:rotate` |
| `audit` | `AuditService` — запись `AuditLog` (без значений секретов) в транзакции изменения |
| `settings` | Определения и значения настроек (в т.ч. динамические), провайдеры ИИ, профили моделей |
| `usage` | Учёт токенов и стоимости, агрегаты |
| `agents` | `CliAgentRunner` (Claude/Gemini CLI), MCP-шлюз (общий и `--element <key>`), `UserInputRequest`, сессии, чат элемента |
| `chat` | Чат проекта (§3.7): треды и сообщения, режимы `CHAT_ONLY` (через `LlmGateway`/CLI, read-only контекст) и `FILE_WRITE` (задача `CHAT_FILE_WRITE` в worktree) |
| `worktrees` | `WorktreeService`, `PreviewInstanceManager`, гейты, publish/merge, генерация SKILL.md |
| `memory` | Qdrant-клиент, эмбеддинги через ai-worker, поиск опыта |
| `realtime` | Socket.IO-gateway, мост Redis pub/sub → клиенты |
| `integrations/google` | OAuth (loopback), Drive v3 клиент, Picker-конфиг |
| `devices`, `alerts` | Реестр устройств (Фаза 1 — только локальный сервер), алерты (Фаза 1 — UI-канал) |

---

## 3. Контракты `@elsync/shared`

Каждый тип имеет парную Zod-схему (`XxxSchema`), тип выводится через `z.infer`. Ниже — нормативная форма.

### 3.1 OriginContext и PipelineDataPayload
```ts
export type PayloadKind = 'text' | 'file' | 'image' | 'audio' | 'video' | 'link' | 'json' | 'alert';
export type SourceType = 'manual' | 'cron' | 'calendar' | 'file_watch' | 'drive_changes' | 'event' | 'messenger' | 'device';
export type ContextMode = 'result_only' | 'full_history';

export interface OriginContext {
  tenantId: string;
  namespace: string;            // по умолчанию `routine:<routineId>`
  runId: string;
  sourceType: SourceType;
  triggeredAt: string;          // ISO-8601
  deviceId?: string;            // устройство-источник (Фаза 1: id локального сервера)
  accountId?: string;           // внешний аккаунт (google:<email>, whatsapp:<jid>…)
  userId?: string;              // кто инициировал (manual)
}

export interface FileRef {
  uri: string;                  // file:///var/elsync/artifacts/<runId>/<payloadId>/<name>
  mime: string;
  sizeBytes: number;
  sha256: string;
  name: string;
  remote?: { provider: 'gdrive'; fileId: string; parents?: string[] }; // для облачных объектов
}

export interface PipelineDataPayload {
  payloadId: string;            // uuid v7
  origin: OriginContext;
  kind: PayloadKind;
  itemKey: string;              // dedup-ключ исходного item (см. §5.3)
  data?: unknown;               // лёгкие данные (≤ 256 КБ сериализованно): text → string, json → object, link → {url,title?}
  files?: FileRef[];            // тяжёлые артефакты
  meta: Record<string, string | number | boolean>; // произвольные метки узлов
  lineage: string[];            // payloadId предков в рамках runId (от источника к текущему)
  producedBy: { nodeId: string; elementKey: string; elementVersion: string };
  createdAt: string;
}

export interface NodeInput {
  current: PipelineDataPayload;
  history?: PipelineDataPayload[]; // только при contextMode = 'full_history' (вся цепочка lineage текущего item)
}
```

### 3.2 Элементы
```ts
export type ElementKind = 'SOURCE' | 'MANIPULATOR' | 'RECEIVER';
export type LifecycleStatus = 'DRAFT' | 'DEMO' | 'PUBLISHED' | 'ARCHIVED';

export interface ElementManifest {
  key: string;                  // 'gdrive.folder.source', 'image.grayscale', 'gdrive.folder.receiver'
  version: string;              // semver
  kind: ElementKind;
  name: { ru: string; en: string };
  description: { ru: string; en: string };
  inputKinds: PayloadKind[];    // для SOURCE — []
  outputKinds: PayloadKind[];   // для RECEIVER — []
  configSchema: JsonSchema;     // JSON Schema (генерируется из Zod) — UI строит форму
  uiSchema?: JsonSchema;        // V2 (U01): декларативное описание контролов Уровня 1 (widgets, secret-refs, folder, customSlotSlug?)
  executionModel?: 'sync' | 'async_job'; // V2 (U01): режим исполнения при внешнем вызове (по умолчанию 'sync')
  requiredSecrets?: string[];   // ключи SettingDefinition с secret=true
  supportsWatch?: boolean;      // SOURCE умеет реактивный триггер
  preserveIncomingKindDefault?: boolean; // RECEIVER
  inputSchema?: JsonSchema;     // только MANIPULATOR: JSON Schema аргумента `input` вызова через API/MCP (§3.2.1)
  outputSchema?: JsonSchema;    // только MANIPULATOR: JSON Schema `data` результата
  exposure?: { api: boolean; mcp: boolean; mcpToolName?: string; scopes?: string[] }; // V2 (U01/U07): внешняя публикация opt-in (default false)
}

export type ElementInvocation = 'graph' | 'api' | 'mcp';
export interface ElementContext {
  origin: OriginContext;
  invocation: ElementInvocation; // узел рутины / REST invoke / MCP-инструмент
  node: { id: string /* nodeKey; вне графа — invocationId */; routineId?: string /* только graph */; config: unknown; contextMode: ContextMode; preserveIncomingKind: boolean };
  secrets: { get(ref: string): Promise<SecretValue> }; // только серверная сторона; SecretValue не сериализуется (§13.2)
  artifacts: { write(name: string, data: Buffer | NodeJS.ReadableStream, mime: string): Promise<FileRef>; read(ref: FileRef): NodeJS.ReadableStream };
  ledger: { expectWrite(absPathOrRemoteId: string, sha256: string): Promise<void> }; // анти-петля
  llm: LlmGateway;              // единая точка вызова моделей с учётом токенов
  progress(delta: { done?: number; failed?: number; total?: number }): void;
  log: ScopedLogger;
  signal: AbortSignal;
}

export interface SourceHandler {
  enumerate(ctx: ElementContext): AsyncIterable<PipelineDataPayload>;           // полный проход (ручной/cron)
  watch?(ctx: ElementContext, emit: (p: PipelineDataPayload) => void): Promise<() => Promise<void>>; // реактивный
  countHint?(ctx: ElementContext): Promise<number | undefined>;                 // для «0 / 100» до старта
}
export interface ManipulatorHandler {
  process(input: NodeInput, ctx: ElementContext): Promise<PipelineDataPayload | PipelineDataPayload[]>;
}
export interface ReceiverHandler {
  deliver(input: NodeInput, ctx: ElementContext): Promise<{ deliveredRef?: string; meta?: Record<string, string> }>;
}
```
`ElementContext` и интерфейсы обработчиков используют Node-типы (Buffer, потоки), поэтому живут в `apps/server/src/elements/element-handler.ts`, а не в `@elsync/shared` (пакет общий с браузером).

### 3.2.1 Манипулятор как MCP-ready модуль (REST API и MCP)
Каждый `MANIPULATOR` проектируется самодостаточным: один и тот же `handler.ts` без переписывания работает в трёх режимах.

| Режим | Точка входа | `ctx.invocation` | Тикет |
|---|---|---|---|
| Узел графа | `RunExecutor` (очередь `runs`) | `graph` | T04 |
| REST API | `POST /api/v1/elements/:key/invoke` — `{ version?, config, input }` → `{ invocationId, element, outputs: PipelineDataPayload[], durationMs }` | `api` | T04 |
| MCP | инструмент `element__<key>` общего шлюза `elsync-mcp` (точки → `_`: `element__image_grayscale`) и отдельный stdio-сервер одного манипулятора `elsync-mcp --element <key>` | `mcp` | T08b |

```ts
export interface ElementInvokeInput { kind: PayloadKind; data?: unknown; files?: FileRef[]; meta?: PayloadMeta } // без служебных полей конверта
export interface ElementInvokeRequest { version?: string /* по умолчанию последняя PUBLISHED */; config: unknown; input: ElementInvokeInput }
export interface ElementInvokeResponse { invocationId: string; element: { key: string; version: string }; outputs: PipelineDataPayload[]; durationMs: number }
```
- Вызов вне графа выполняется **внутри сервера** (`ElementInvoker`): `config` проверяется `configSchema`, `input` — `inputSchema` (если задана) и затем как `PipelineDataPayload`, результат — `outputSchema`. Секреты, `LlmGateway`, артефакты и учёт `TokenUsage` — те же, что у узла.
- Сервер сам собирает конверт: `payloadId`, `itemKey`, `lineage: []`, `producedBy` и `OriginContext { tenantId, namespace: 'element:<key>', runId: invocationId, sourceType: 'api' | 'mcp', userId }`. `invocationId` пишется в `TokenUsage` и `AuditLog`.
- Вне графа нет рутины и состояния узла: манипулятор не опирается на `ctx.node.routineId` и `ElementState`, `ctx.ledger` — no-op. Манипулятору, которому это нужно, автор ставит `exposure: { api: false, mcp: false }`.
- Вне графа (REST/MCP) для внешних клиентов (`U07`): **строго запрещена передача произвольных локальных `file://` путей**; бинарные и крупные входы принимаются только малыми встроенными данными или через `artifactId` (`POST /api/v1/artifacts/upload`) в песочнице `namespace` (старый `files?: FileRef[]` внутри графа сохраняется для внутренних узлов).
- В Фазе 1 вне графа вызываются только `MANIPULATOR`; у SOURCE/RECEIVER `exposure` = `false`, `inputSchema`/`outputSchema` запрещены (побочные эффекты и watch-режим).
- `elsync-mcp --element <key>` / `elsync-mcp --manipulator <slug>`, а также Streamable HTTP MCP-эндпоинты `/api/mcp/streamable-http` и `/api/mcp/manipulators/:slug` (`U07`) публикуют инструменты с scoped Bearer-токеном (привязка к `tenant_id`, `namespace`, `slug`); в список попадают только `PUBLISHED` манипуляторы с включённым opt-in `exposure.mcp = true`.
- Для режима `executionModel: 'async_job'` REST `POST /api/v1/manipulators/:slug/invoke` мгновенно возвращает `{ jobId }` + статус по `GET /api/v1/jobs/:jobId` и прогресс-нотификации в MCP.

### 3.3 Рутина, граф, запуск
```ts
export type ExecutionMode = 'auto' | 'step_confirm';
export type TriggerType = 'MANUAL' | 'CRON' | 'CALENDAR' | 'FILE_WATCH' | 'DRIVE_CHANGES' | 'EVENT';

export interface GraphNode {
  id: string;                    // стабилен между версиями (для чата элемента и diff)
  elementKey: string; elementVersion: string;
  label: string;
  config: unknown;               // валидируется configSchema элемента
  contextMode: ContextMode;      // default 'result_only'
  preserveIncomingKind?: boolean;// только RECEIVER, default true
  status: LifecycleStatus;       // DEMO для новых/изменённых узлов в worktree
  approved: boolean;             // нажата Done на Этапе 2
  position: { x: number; y: number };
}
export interface GraphEdge { id: string; from: string; to: string; fromPort?: string; toPort?: string }
export interface TriggerSpec { id: string; type: TriggerType; enabled: boolean; sourceNodeId?: string; config: unknown } // cron: {expr,tz}; FILE_WATCH: {debounceMs}; DRIVE_CHANGES: {pollSec}

export interface RoutineGraph { schemaVersion: 1; nodes: GraphNode[]; edges: GraphEdge[]; triggers: TriggerSpec[] }

export interface Routine {
  id: string; tenantId: string; folderId: string; slug: string; name: string; description?: string;
  status: LifecycleStatus; executionMode: ExecutionMode; concurrency: number; priority: number;
  draftVersionId?: string; publishedVersionId?: string; worktreeJobId?: string;
}

export type RunStatus = 'QUEUED' | 'RUNNING' | 'AWAITING_CONFIRM' | 'PAUSED_ALERT' | 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'ABORTED';
export type StepStatus = 'PENDING' | 'RUNNING' | 'AWAITING_CONFIRM' | 'SUCCEEDED' | 'SKIPPED' | 'FAILED';
export interface RunProgress { runId: string; status: RunStatus; itemsTotal: number | null; itemsDone: number; itemsFailed: number; perNode: Record<string, { done: number; failed: number }> }

// Идентификаторы: во всех контрактах, REST и WS `nodeId` ≡ `GraphNode.id` ≡ `NodeInstance.nodeKey` (стабилен между версиями);
// `TriggerSpec.id` ≡ `Trigger.triggerKey`. Суррогатные `NodeInstance.id` / `Trigger.id` наружу не отдаются (§6.1).

export interface RoutineExport { format: 'elsync.routine'; formatVersion: 1; exportedAt: string; routine: Pick<Routine,'name'|'slug'|'description'|'executionMode'|'concurrency'|'priority'>; graph: RoutineGraph; elements: Array<{ key: string; version: string }> } // без секретов
```

### 3.4 Алерты
```ts
export type AlertAction = 'retry' | 'skip_step' | 'abort_run';
export interface Alert {
  id: string; runId: string; stepId: string; routineId: string;
  origin: OriginContext;                  // deviceId/accountId обязательны в тексте уведомления
  severity: 'warning' | 'error';
  title: string; message: string;
  actions: AlertAction[];
  allowFreeText: boolean;
  status: 'OPEN' | 'RESOLVING' | 'RESOLVED';
  resolution?: AlertResolution;
  channels: Array<'ui' | 'whatsapp' | 'telegram'>;   // Фаза 1: только 'ui'
}
export interface AlertResolution {                    // свободный ответ → ИИ-резолвер (Фаза 2) → этот JSON
  action: AlertAction;
  patchConfig?: Record<string, unknown>;              // правка config узла для retry
  note?: string;
  resolvedBy: 'user_button' | 'ai_resolver';
  model?: string;
}
```

### 3.5 Устройства, агенты, настройки
```ts
export type DeviceCategory = 'SERVER' | 'CONTROL_CONSOLE' | 'EXTERNAL_HDD' | 'MOBILE_PHONE' | 'LAN_ONLY' | 'SPECIALIZED';
export interface Device { id: string; tenantId: string; name: string; category: DeviceCategory; subtype?: string; status: 'ONLINE'|'OFFLINE'|'UNKNOWN'; capabilities: string[]; networkPolicy: 'LOCAL'|'LAN_ONLY'|'TAILSCALE'; lastSeenAt?: string; meta: Record<string, unknown> }

export type AgentJobKind = 'CREATE_ROUTINE' | 'EDIT_ROUTINE' | 'EDIT_NODE' | 'CREATE_ELEMENT' | 'ADD_SETTING' | 'CHAT_FILE_WRITE';
export type AgentJobStatus = 'QUEUED' | 'PREPARING' | 'RUNNING' | 'WAITING_USER' | 'TESTING' | 'READY_FOR_REVIEW' | 'PUBLISHING' | 'PUBLISHED' | 'FAILED' | 'DISCARDED';
export interface AgentPrompt { kind: AgentJobKind; text: string; inputMode: 'text' | 'voice'; folderId?: string; routineId?: string; nodeId?: string; elementKind?: ElementKind; model: { agent: 'claude_cli' | 'gemini_cli'; modelId?: string }; toggles?: Record<string, boolean>; chatThreadId?: string /* только CHAT_FILE_WRITE (обязательно) */ }

export type UserInputKind = 'TEXT' | 'SECRET' | 'QR' | 'CONFIRM' | 'CHOICE' | 'FOLDER_PICK' | 'OAUTH_CONNECT' | 'INSTRUCTIONS';
export interface UserInputRequest { id: string; jobId: string; kind: UserInputKind; title: string; body: string /* markdown */; options?: Array<{ id: string; label: string }>; settingKey?: string; qrPayload?: string; status: 'PENDING'|'ANSWERED'|'CANCELLED'|'EXPIRED'; expiresAt?: string }
export interface UserInputAnswer { requestId: string; text?: string; choiceIds?: string[]; confirmed?: boolean; secretId?: string /* значение секрета уходит отдельным эндпоинтом и не попадает в ответ агенту */; folder?: { provider: 'local'|'gdrive'; id: string; path?: string } }

export interface SettingDefinition { key: string; group: string; label: { ru: string; en: string }; help?: { ru: string; en: string }; type: 'string'|'secret'|'number'|'boolean'|'select'|'json'; options?: string[]; required: boolean; origin: 'BUILTIN'|'GENERATED' }
```

### 3.6 Realtime — см. §9 (`RealtimeEvents` — типизированная карта событий в `packages/shared/src/realtime.ts`).

### 3.7 Чат проекта (`packages/shared/src/chat.ts`)
Сквозной чат для обсуждения архитектуры, помощи с промптами и создания скиллов/документов. Модель переключается прямо в чате, голосовой ввод — 🎙 через `POST /stt`, каждый вызов модели учитывается в `TokenUsage`.
```ts
export type ChatMode = 'CHAT_ONLY' | 'FILE_WRITE';   // по умолчанию CHAT_ONLY (главный чат строго Read-Only; правки кода — через agent_instructions)
export type ChatScopeType = 'PROJECT' | 'ROUTINE' | 'ELEMENT';
export type ChatRole = 'user' | 'assistant' | 'system';
export type ChatTarget =
  | { type: 'provider'; providerId: string; modelId: string }              // ИИ-провайдер через LlmGateway (Claude API, Gemini Interactions, Ollama, …); modelId — из списка провайдера
  | { type: 'cli'; agent: 'claude_cli' | 'gemini_cli'; modelId?: string }; // CLI-агент; без modelId — модель CLI по умолчанию
export interface DraftPrompt {                       // структурированный черновик готового промпта
  goal: 'ROUTINE' | 'ELEMENT'; title: string; text: string /* ≤ 20 000, как AgentPrompt.text */;
  elementKind?: ElementKind;                         // ELEMENT — обязательно
  folderId?: string; executionMode?: ExecutionMode;  // только ROUTINE
  toggles?: Record<string, boolean>;                 // только ELEMENT
}
export interface ChatThread {
  id: string; tenantId: string; title: string; mode: ChatMode; target: ChatTarget;
  scopeType?: ChatScopeType; scopeId?: string;       // V2 (U02/U05): PROJECT | ROUTINE | ELEMENT
  rollingSummary?: string;                           // V2 (U05): сжатая память для Sliding Window
  routineId?: string; folderId?: string; worktreeJobId?: string; createdAt: string; updatedAt: string;
}
export interface ChatMessage {
  id: string; tenantId: string; threadId: string; role: ChatRole; content: string /* markdown */;
  status?: 'QUEUED' | 'COMPLETED' | 'FAILED';        // V2 (U05): DB-First, ровно 2 записи в БД
  modelUsed?: string; inputTokens?: number; outputTokens?: number;
  draftPrompt?: DraftPrompt; fileDiff?: WorktreeDiff; tokenUsageId?: string; createdAt: string;
}
```
Режимы и архитектура V2 (`U05`–`U06`):
- **Разделение «Мозг» vs «Руки»:** центральный чат (`CHAT_ONLY`, `scopeType = PROJECT | ROUTINE | ELEMENT`) видит контекст проекта и выбранного объекта, позволяет переключать модель на лету посреди одного диалога (история едина), **ничего не меняет на `main` напрямую** и пробрасывает готовые инструкции одной кнопкой в таблицу `agent_instructions` → изолированный `git worktree` (Вариант А: полный автомат внутри worktree → `DEMO` → ручной `Done` + «Опубликовать»).
- **DB-First + Transactional Outbox + строго 2 записи в БД на сообщение/инструкцию:** `INSERT (status = 'QUEUED')` + постановка в BullMQ (`chat_realtime` с высоким приоритетом для живого чата; `agent_worktree` для фоновых задач worktree) → живые токены и прогресс стримятся по Socket.IO **только в RAM** (события `chat.stream.delta`, `agent.stream.delta`) → один финальный `UPDATE (COMPLETED | FAILED)`.
- **Sliding Window:** системный контракт под Prompt Caching + `rollingSummary` (поддерживается Уровнем 1/2) + последние 6–10 реплик + топ-3 фрагмента Qdrant.
- **Тяжёлые логи/диффы worktree:** пишутся на диск в `file://` с авторотацией (TTL 7–14 дней); перечень выполненных `agent_instructions` и чат-сессий элемента отображается в инспекторе элемента (§14.3a).

---

## 4. Движок выполнения

### 4.1 Очередь
- BullMQ, Redis. Очереди: `runs` (main, префикс `elsync`), превью-инстансы используют ту же очередь `runs` с префиксом `preview:<jobId>` (Redis-ключи `preview:<jobId>:runs:*`), `agent-jobs`, `triggers:maintenance`.
- Приоритеты (меньше = важнее): `manual = 1`, `alert_retry = 2`, `file_watch/drive_changes = 5`, `cron/calendar = 10`; рутина может сдвинуть ±2 полем `priority`.
- Параллелизм: глобальный `ENGINE_CONCURRENCY` (default 4) запусков; на рутину `routine.concurrency` (default 1) — пересекающиеся запуски ждут в очереди (BullMQ group/ключ блокировки в Redis `lock:routine:<id>`).
- Внутри запуска items обрабатываются с параллелизмом `ITEM_CONCURRENCY` (default 4), порядок шагов item — по топологической сортировке DAG.

### 4.2 Жизненный цикл запуска
```
QUEUED → RUNNING → (AWAITING_CONFIRM ⇄ RUNNING)* → SUCCEEDED | PARTIAL | FAILED | ABORTED
              └──► PAUSED_ALERT ──(retry|skip_step)──► RUNNING
                               └──(abort_run)────────► ABORTED
```
1. `RunExecutor` берёт job `{runId}`, грузит `RoutineVersion`, строит DAG.
2. Источник(и): `countHint` → `itemsTotal` (если известен), затем `enumerate()` → для каждого item: дедуп-проверка → создание `RunItem` → прогон по узлам.
3. Каждый шаг: `RunStep(PENDING→RUNNING)`, вход сохраняется как `PayloadSnapshot` (JSON + ссылки на файлы), выход — тоже.
4. Параллельные ветки: выход узла копируется (ссылочно) во все исходящие рёбра; узел с несколькими входами (join) в Фазе 1 запрещён валидатором (только fan-out). 
5. `contextMode = full_history` → в `NodeInput.history` подгружаются снапшоты всех предков по `lineage` текущего item в этом runId.
6. `preserveIncomingKind = true` → приёмник обязан доставить payload того же `kind`, что пришёл (валидатор: если `kind ∉ receiver.inputKinds` — ошибка валидации графа, не рантайма).
7. Прогресс: после каждого завершённого item публикуется `run.progress` (троттлинг 250 мс). UI показывает `itemsDone / itemsTotal` («100 / 100»).
8. Итог: все items успешны → `SUCCEEDED`; часть упала и пропущена (`skip_step`) → `PARTIAL`; неустранимая ошибка конфигурации → `FAILED`.

### 4.3 step_confirm
Перед каждым шагом (для первого item — каждого узла; далее — по настройке `confirmScope: 'first_item' | 'every_item'`, default `first_item`) шаг переходит в `AWAITING_CONFIRM`, публикуется `run.step.awaiting_confirm`; продолжение — `POST /runs/:id/steps/:stepId/confirm {decision: 'continue'|'skip'|'abort'}`. В `first_item` узел подтверждается один раз за запуск (`continue` по любому его шагу открывает узел для остальных items); пока подтверждения узла ждёт один item, остальные items ждут на этом узле без собственной карточки. UI: карточка подтверждения в рабочей области рутины.

### 4.4 Alert & Resume
- Исключение в шаге после `maxAttempts` (default 3, экспоненциальный backoff 2/8/30 с) → `RunStep.FAILED`, `Run.PAUSED_ALERT`, создаётся `Alert` со ссылкой на снапшот входа. Остальные items, не зависящие от упавшего шага, продолжают обрабатываться; запуск остаётся в `PAUSED_ALERT`, пока есть открытые алерты.
- Текст уведомления обязательно содержит `deviceId` и `accountId` (или «—»).
- `retry` — повтор шага с тем же снапшотом (+ опционально `patchConfig`); `skip_step` — шаг `SKIPPED`, item завершается без дальнейших узлов этой ветки; `abort_run` — отмена всех незавершённых items.
- Свободный текст: Фаза 1 — сохраняется в алерте, кнопки работают; ИИ-резолвер (Ollama/дефолтная модель → `AlertResolution` через Structured Outputs) — Фаза 2. Интерфейс `AlertResolverService` заложен в Фазе 1.
- Запуск переживает рестарт сервера: состояние в PostgreSQL, job в BullMQ; при старте `RunRecoveryService` возвращает `RUNNING`-запуски без живого воркера в очередь (продолжение с первого незавершённого шага).

---

## 5. Триггеры, анти-петля, дедупликация

### 5.1 Типы триггеров (Фаза 1)
| Тип | Реализация | Конфиг |
|---|---|---|
| `MANUAL` | `POST /routines/:id/runs` | — |
| `CRON` | BullMQ repeatable job | `{ expr: string; tz: string }` |
| `FILE_WATCH` | Chokidar, `awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 200 }`, `ignoreInitial: true` | `{ path, glob?, debounceMs? }` (из узла-источника `local.folder.source`) |
| `DRIVE_CHANGES` | Drive v3 `changes.list` с сохранённым `startPageToken`, опрос `pollSec` (default 60) | `{ pollSec }` |
| `CALENDAR`, `EVENT` | Заглушки интерфейса | Фаза 2+ |

Реактивный триггер не создаёт запуск на каждое событие: события копятся в окне `debounceMs` (default 5000) и создают один запуск с пачкой items. Если для рутины уже есть `QUEUED`-запуск того же триггера — items добавляются в него.

### 5.2 Анти-петля (write-ledger)
- Перед записью в наблюдаемое место (локальная папка / Drive-папка) элемент вызывает `ctx.ledger.expectWrite(target, sha256)`; запись хранится в Redis `ledger:<tenant>:<sha256(target)>` с TTL 15 мин.
- Watcher при событии вычисляет sha256 содержимого; совпадение с ledger → событие игнорируется и запись ledger удаляется.
- Дополнительно игнорируются временные файлы `*.elsync-tmp`, `.~*`, `*.part`; запись идёт во временный файл с атомарным rename.
- Для Drive: файлы, созданные elsync, получают `appProperties.elsyncRunId`; изменения с этим свойством игнорируются триггером той же рутины.

### 5.3 Дедупликация
```
normalizedPathOrId = local: realpath в NFC, lower-case на case-insensitive ФС; gdrive: "gdrive:" + fileId
contentSha256      = SHA-256 содержимого (для Drive — md5Checksum недостаточно; берём sha256Checksum, если API отдаёт, иначе считаем при скачивании)
sourceOrRunMarker  = "<routineId>:<nodeKey>" источника (обычный режим; стабилен между версиями, поэтому публикация v2 не вызывает переобработку) | runId (принудительная переобработка, флаг reprocess=true)
dedupKey           = SHA-256(normalizedPathOrId + "|" + contentSha256 + "|" + sourceOrRunMarker)
```
Уникальность `(tenantId, namespace, dedupKey)` в таблице `dedup_entries`; запись создаётся при постановке item (`status = IN_PROGRESS`), финализируется при успехе (`DONE`); упавшие items (`FAILED`) не блокируют повтор.

### 5.4 Transactional Delete (Фаза 3, контракт фиксируется сейчас)
Для `MOVE_TO_CLOUD`: загрузка → сверка sha256 облачной копии → запись `TransferReceipt` → только затем локальное удаление; при несовпадении — алерт, локальный файл не трогается.

---

## 6. Схема PostgreSQL (Prisma)

PostgreSQL 16 + расширение `vector` (pgvector — резерв на случай работы без Qdrant; в Фазе 1 не используется кодом, только установлено). Все таблицы содержат `tenant_id` (кроме `tenants`). Имена моделей — PascalCase, таблиц — snake_case через `@@map`. Ниже — нормативная схема (сокращено: `@@map`, `@updatedAt`, индексы по `tenantId` подразумеваются для каждой модели). Запись компактная: `;` внутри модели означает перенос строки; в `schema.prisma` (T02) каждое поле — на своей строке.

```prisma
enum Role            { OWNER ADMIN CONSOLE_RESTRICTED CHILD_SOURCE_ONLY }
enum Lifecycle       { DRAFT DEMO PUBLISHED ARCHIVED }
enum ElementKind     { SOURCE MANIPULATOR RECEIVER }
enum ElementOrigin   { BUILTIN GENERATED }
enum ExecutionMode   { auto step_confirm }
enum ContextMode     { result_only full_history }
enum TriggerType     { MANUAL CRON CALENDAR FILE_WATCH DRIVE_CHANGES EVENT }
enum RunStatus       { QUEUED RUNNING AWAITING_CONFIRM PAUSED_ALERT SUCCEEDED PARTIAL FAILED ABORTED }
enum StepStatus      { PENDING RUNNING AWAITING_CONFIRM SUCCEEDED SKIPPED FAILED }
enum RunTarget       { MAIN PREVIEW }
enum AlertStatus     { OPEN RESOLVING RESOLVED }
enum DeviceCategory  { SERVER CONTROL_CONSOLE EXTERNAL_HDD MOBILE_PHONE LAN_ONLY SPECIALIZED }
enum ProviderType    { ANTHROPIC GEMINI OLLAMA OPENAI_COMPAT }
enum CliAgentType    { CLAUDE_CLI GEMINI_CLI }
enum WorktreeKind    { ROUTINE ELEMENT SETTING CHAT }   // CHAT — FILE_WRITE Чата проекта (T03)
enum WorktreeStatus  { CREATING ACTIVE TESTING READY MERGING MERGED DISCARDED FAILED }
enum AgentJobStatus  { QUEUED PREPARING RUNNING WAITING_USER TESTING READY_FOR_REVIEW PUBLISHING PUBLISHED FAILED DISCARDED }
enum InputKind       { TEXT SECRET QR CONFIRM CHOICE FOLDER_PICK OAUTH_CONNECT INSTRUCTIONS }
enum InputStatus     { PENDING ANSWERED CANCELLED EXPIRED }
enum DedupStatus     { IN_PROGRESS DONE FAILED }
enum ChatMode        { CHAT_ONLY FILE_WRITE }            // T03, §3.7
enum ChatRole        { user assistant system }

model Tenant { id String @id; name String; createdAt DateTime @default(now()) }   // seed: id = 'local'

// ── Пользователи и доступ (задел под Google OAuth и пульты) ─────────────
model User {
  id String @id @default(uuid()) ; tenantId String
  email String? ; displayName String
  role Role @default(OWNER)
  googleSub String? @unique                 // Фаза 4
  isLocalOwner Boolean @default(false)      // Фаза 1: единственный пользователь
  createdAt DateTime @default(now()) ; lastLoginAt DateTime?
  @@unique([tenantId, email])
}
model AccessGrant {                         // права пультов / дочерних устройств (Фаза 4, таблица — с Фазы 1)
  id String @id @default(uuid()) ; tenantId String
  userId String? ; deviceId String?
  scope String                              // 'routine:<id>' | 'folder:<id>' | 'device:<id>' | '*'
  actions String[]                          // ['view','run','edit','approve','source_only']
  createdAt DateTime @default(now())
}
model AuthSession { id String @id ; tenantId String ; userId String ; tokenHash String @unique ; expiresAt DateTime ; createdAt DateTime @default(now()) }

// ── Папки, рутины, версии, узлы ───────────────────────────────────────
model Folder { id String @id @default(uuid()) ; tenantId String ; parentId String? ; name String ; sortOrder Int @default(0) ; @@unique([tenantId, parentId, name]) }
model Routine {
  id String @id @default(uuid()) ; tenantId String ; folderId String
  slug String ; name String ; description String?
  status Lifecycle @default(DRAFT)
  executionMode ExecutionMode @default(auto)
  concurrency Int @default(1) ; priority Int @default(0)
  draftVersionId String? ; publishedVersionId String?
  worktreeJobId String?                     // активная агентская задача
  createdAt DateTime @default(now()) ; updatedAt DateTime @updatedAt
  @@unique([tenantId, slug])
}
model RoutineVersion {
  id String @id @default(uuid()) ; tenantId String ; routineId String
  version Int ; status Lifecycle
  graph Json                                // RoutineGraph (каноническая копия для экспорта/diff)
  gitBranch String? ; gitCommit String?     // для DEMO — ветка worktree; для PUBLISHED — merge-коммит
  createdBy String ; createdAt DateTime @default(now())
  @@unique([routineId, version])
}
model NodeInstance {                        // проекция graph.nodes одной версии (FK, прогресс, чат)
  id String @id @default(uuid())            // суррогатный ключ строки; наружу не отдаётся
  tenantId String ; routineId String ; routineVersionId String ; elementDefinitionId String
  nodeKey String                            // = GraphNode.id, стабилен между версиями рутины (§6.1)
  label String ; config Json ; contextMode ContextMode @default(result_only)
  preserveIncomingKind Boolean @default(true)
  status Lifecycle ; approvedAt DateTime?
  positionX Float ; positionY Float
  @@unique([routineVersionId, nodeKey]) @@index([routineId, nodeKey])
}
model Edge { id String @id @default(uuid()) ; tenantId String ; routineVersionId String ; fromNodeKey String ; toNodeKey String ; fromPort String? ; toPort String? }
model Trigger {
  id String @id @default(uuid()) ; tenantId String ; routineId String ; routineVersionId String
  triggerKey String                         // = TriggerSpec.id, стабилен между версиями
  type TriggerType ; enabled Boolean @default(true) ; sourceNodeKey String? ; config Json
  cursor Json?                              // drive startPageToken, последний обработанный mtime и т.п.
  cursorFingerprint String?                 // SHA-256 полей, идентифицирующих источник (folderId/path/glob) — условие переноса cursor (§6.1)
  @@unique([routineVersionId, triggerKey])
}
model ElementDefinition {
  id String @id @default(uuid()) ; tenantId String
  key String ; version String ; kind ElementKind ; origin ElementOrigin
  status Lifecycle ; name Json ; description Json
  configSchema Json ; inputKinds String[] ; outputKinds String[] ; requiredSecrets String[]
  inputSchema Json? ; outputSchema Json?    // только MANIPULATOR: схемы вызова через API/MCP (§3.2.1, T03)
  exposeApi Boolean @default(false) ; exposeMcp Boolean @default(false) // ElementManifest.exposure; seed: манипуляторы — true
  implementationPath String                 // apps/server/src/elements/<kind>/<key>/
  gitBranch String? ; gitCommit String?
  createdAt DateTime @default(now())
  @@unique([tenantId, key, version])
}
model ElementState {                        // персистентное состояние узла; не зависит от версии рутины (§6.1)
  id String @id @default(uuid()) ; tenantId String
  routineId String ; nodeKey String
  scope String @default("main")             // 'main' | 'preview:<jobId>'
  key String ; value Json ; updatedAt DateTime @updatedAt
  @@unique([routineId, nodeKey, scope, key])
}

// ── Запуски ─────────────────────────────────────────────────────────
model Run {
  id String @id @default(uuid()) ; tenantId String ; routineId String ; routineVersionId String
  status RunStatus @default(QUEUED) ; target RunTarget @default(MAIN) ; previewJobId String?
  triggerType TriggerType ; triggerId String? ; priority Int
  origin Json                               // OriginContext без runId-рекурсии
  itemsTotal Int? ; itemsDone Int @default(0) ; itemsFailed Int @default(0) ; itemsSkipped Int @default(0)
  reprocess Boolean @default(false)
  enumeratedAt DateTime?                 // источники перечислены полностью; null → при восстановлении перечисление идемпотентно досоздаёт items
  queuedAt DateTime @default(now()) ; startedAt DateTime? ; finishedAt DateTime? ; error Json?
  @@index([routineId, queuedAt])
}
model RunItem { id String @id @default(uuid()) ; tenantId String ; runId String ; itemKey String ; label String ; status StepStatus ; @@unique([runId, itemKey]) }
model RunStep {
  id String @id @default(uuid()) ; tenantId String ; runId String ; runItemId String
  nodeInstanceId String ; nodeKey String   // точная версия узла + стабильный ключ для агрегатов
  status StepStatus ; attempt Int @default(0)
  inputSnapshotId String? ; outputSnapshotId String?
  error Json? ; startedAt DateTime? ; finishedAt DateTime? ; durationMs Int?
  @@index([runId, status])
}
model PayloadSnapshot { id String @id ; tenantId String ; runId String ; payload Json ; createdAt DateTime @default(now()) } // id = payloadId
model DedupEntry {
  id String @id @default(uuid()) ; tenantId String ; namespace String ; dedupKey String
  status DedupStatus ; runId String ; createdAt DateTime @default(now()) ; finalizedAt DateTime?
  @@unique([tenantId, namespace, dedupKey])
}
model Alert {
  id String @id @default(uuid()) ; tenantId String ; runId String ; stepId String ; routineId String
  severity String ; title String ; message String
  deviceId String? ; accountId String?
  actions String[] ; allowFreeText Boolean @default(true) ; freeText String?
  status AlertStatus @default(OPEN) ; resolution Json? ; channels String[]
  createdAt DateTime @default(now()) ; resolvedAt DateTime?
}

// ── Секреты, настройки, провайдеры, учёт ────────────────────────────
model Secret {
  id String @id @default(uuid()) ; tenantId String
  name String                               // 'anthropic.apiKey', 'google.oauth.refresh:<email>', 'setting:<key>'
  ciphertext Bytes ; iv Bytes ; authTag Bytes ; keyVersion Int @default(1)
  last4 String? ; createdAt DateTime @default(now()) ; updatedAt DateTime @updatedAt
  @@unique([tenantId, name])
}
model SettingDefinition { id String @id @default(uuid()) ; tenantId String ; key String ; group String ; label Json ; help Json? ; type String ; options String[] ; required Boolean ; origin ElementOrigin ; @@unique([tenantId, key]) }
model SettingValue { id String @id @default(uuid()) ; tenantId String ; definitionId String @unique ; value Json? ; secretId String? ; updatedAt DateTime @updatedAt }
model AiProvider { id String @id @default(uuid()) ; tenantId String ; type ProviderType ; name String ; baseUrl String? ; secretId String? ; enabled Boolean @default(true) ; lastCheckAt DateTime? ; lastCheckOk Boolean? }
model ModelProfile {
  id String @id @default(uuid()) ; tenantId String
  purpose String                            // 'routine_build' | 'element_runtime' | 'alert_resolver' | 'stt_postprocess'
  primary Json                              // { providerId, modelId, effort? }
  fallbacks Json                            // [{ providerId, modelId }]
  @@unique([tenantId, purpose])
}
model ModelPrice { id String @id @default(uuid()) ; provider ProviderType ; modelId String ; inputPerMTok Decimal ; outputPerMTok Decimal ; cacheReadPerMTok Decimal? ; cacheWritePerMTok Decimal? ; validFrom DateTime ; @@unique([provider, modelId, validFrom]) }
model TokenUsage {
  id String @id @default(uuid()) ; tenantId String
  provider ProviderType ; modelId String ; source String     // 'api' | 'claude_cli' | 'gemini_cli' | 'ollama'
  routineId String? ; runId String? ; agentJobId String? ; nodeKey String?
  inputTokens Int ; outputTokens Int ; cacheReadTokens Int @default(0) ; cacheWriteTokens Int @default(0)
  costUsd Decimal? ; costSource String      // 'reported' (CLI total_cost_usd) | 'computed' (ModelPrice) | 'unknown' (цена не задана → costUsd = null)
  at DateTime @default(now())
  @@index([tenantId, at]) @@index([routineId, at])
}
model CliAgent { id String @id @default(uuid()) ; tenantId String ; type CliAgentType ; binPath String ; version String? ; isDefault Boolean @default(false) ; authMode String /* 'api_key' | 'subscription_login' */ ; secretId String? ; lastCheckAt DateTime? ; lastCheckOk Boolean? ; lastCheckOutput String? }
model OAuthConnection {
  id String @id @default(uuid()) ; tenantId String ; provider String /* 'google' */ ; accountEmail String
  scopes String[]                           // фактически выданные скоупы (из ответа token endpoint)
  refreshSecretId String
  scopeUpgrades Json @default("[]")         // [{ scope, reason, requestedAt, approvedByUserId, approvedAt, grantedAt? }] — инкрементальный дозапрос (§13.5)
  createdAt DateTime @default(now())
  @@unique([tenantId, provider, accountEmail])
}

// ── Агенты и worktree ───────────────────────────────────────────────
model Worktree {
  id String @id @default(uuid()) ; tenantId String
  kind WorktreeKind ; slug String ; branch String @unique ; path String @unique
  baseCommit String ; headCommit String? ; mergeCommit String?
  status WorktreeStatus ; previewPort Int? ; previewPid Int? ; previewUrl String?
  routineId String? ; elementDefinitionId String? ; settingKey String?
  createdAt DateTime @default(now()) ; mergedAt DateTime? ; removedAt DateTime?
}
model AgentJob {
  id String @id @default(uuid()) ; tenantId String ; worktreeId String?
  kind String ; status AgentJobStatus ; prompt Json  /* AgentPrompt */
  cliAgentId String ; cliSessionId String?           // для --resume
  nodeKey String?                                    // чат конкретного элемента
  summary String? ; error Json?
  createdAt DateTime @default(now()) ; startedAt DateTime? ; finishedAt DateTime?
}
model AgentMessage { id String @id @default(uuid()) ; tenantId String ; jobId String ; nodeKey String? ; role String /* user|agent|system|tool */ ; kind String /* text|progress|diff|gate_result */ ; content Json ; createdAt DateTime @default(now()) }
model UserInputRequest { id String @id @default(uuid()) ; tenantId String ; jobId String ; kind InputKind ; title String ; body String ; options Json? /* Array<{id,label}> */ ; settingKey String? ; qrPayload String? ; status InputStatus @default(PENDING) ; answer Json? ; expiresAt DateTime? ; createdAt DateTime @default(now()) ; answeredAt DateTime? } // allowlist CONFIRM хранит кнопки в options и пути в body (DTO вычисляет details)
// ── Токены доступа MCP (§10.3, аддитивная миграция T08b + V2 U02) ─────
model McpAccessToken {
  id String @id @default(uuid()) ; tenantId String ; kind McpTokenKind /* JOB | ELEMENT */
  tokenHash String @unique ; last4 String? ; jobId String? ; elementKeys String[] @default([])
  namespace String? ; scopes String[] @default([]) // V2 (U02/U07): scoped Bearer для внешнего шлюза
  label String? ; createdByUserId String?
  createdAt DateTime @default(now()) ; expiresAt DateTime? ; revokedAt DateTime? ; lastUsedAt DateTime?
  @@index([tenantId]) @@index([jobId])
}

// ── Чат проекта (§3.7, T03 + V2 U02) ─────────────────────────────────
model ChatThread {
  id String @id @default(uuid()) ; tenantId String ; title String
  mode ChatMode @default(CHAT_ONLY)
  scopeType ChatScopeType @default(PROJECT)         // V2: PROJECT | ROUTINE | ELEMENT
  scopeId String?                                   // V2: routineId или elementKey
  rollingSummary String?                            // V2: сжатая память для Sliding Window
  delegationPolicy Json?                            // V2: правила делегирования субагентам
  target Json                                       // ChatTarget: { type: 'provider', providerId, modelId } | { type: 'cli', agent, modelId? }
  routineId String? ; folderId String?              // фокус контекста (FK, SetNull)
  worktreeJobId String?                             // FILE_WRITE: AgentJob CHAT_FILE_WRITE (FK, SetNull)
  createdAt DateTime @default(now()) ; updatedAt DateTime @updatedAt
  @@index([tenantId, updatedAt])
}
model ChatMessage {
  id String @id @default(uuid()) ; tenantId String ; threadId String   // FK Cascade
  role ChatRole ; content String                    // markdown
  status OutboxStatus @default(COMPLETED)           // V2 (U02/U05): QUEUED | COMPLETED | FAILED (ровно 2 записи)
  modelUsed String? ; inputTokens Int? ; outputTokens Int?
  draftPrompt Json?                                 // DraftPrompt { goal: ROUTINE|ELEMENT, … }
  fileDiff Json?                                    // WorktreeDiff (FILE_WRITE)
  tokenUsageId String?                              // FK → TokenUsage, SetNull
  createdAt DateTime @default(now())
  @@index([threadId, createdAt])
}
// Отдельная таблица проброшенных инструкций из чата / промпт-окон (V2 U02):
model AgentInstruction {
  id String @id @default(uuid()) ; tenantId String
  chatSessionId String? ; sourceMessageId String?
  scopeType ChatScopeType ; scopeId String? ; promptText String ; targetOrchestrator String
  status String                                     // QUEUED | RUNNING | DEMO_READY | PUBLISHED | FAILED
  gitBranch String? ; worktreePath String? ; previewUrl String?
  subagentRunsJson Json? ; logFileUri String? ; testSummaryJson Json? ; resultSummary String?
  agentJobId String? ; createdAt DateTime @default(now()) ; finishedAt DateTime?
  @@index([tenantId, createdAt]) @@index([scopeType, scopeId])
}
// Настраиваемые бюджеты токенов на задачу/сессию/сутки (V2 U02/U04):
model TokenBudget {
  id String @id @default(uuid()) ; tenantId String ; scope String /* job | session | daily */ ; scopeId String?
  maxTokens Int? ; maxCostUsd Decimal? ; warnRatio Float @default(0.8) ; onLimitAction String @default("pause")
  createdAt DateTime @default(now()) ; updatedAt DateTime @updatedAt
}

// ── Устройства и аудит ──────────────────────────────────────────────
model Device { id String @id @default(uuid()) ; tenantId String ; name String ; category DeviceCategory ; subtype String? ; status String @default("UNKNOWN") ; capabilities String[] ; networkPolicy String @default("LOCAL") ; meta Json ; lastSeenAt DateTime? ; createdAt DateTime @default(now()) }
model AuditLog { id String @id @default(uuid()) ; tenantId String ; actorUserId String? ; actorAgentJobId String? ; action String ; target String ; details Json ; at DateTime @default(now()) }
```

Seed (Фаза 1): tenant `local`; `User{ role: OWNER, isLocalOwner: true }`; `Device{ category: SERVER, name: hostname }`; папка «Входящие»; встроенные `ElementDefinition` (§10.7); `SettingDefinition` из `config/settings/definitions/*.json`; `ModelProfile` по назначениям — с пустыми `primary`/`fallbacks`. Конкретные modelId и `ModelPrice` не сидируются (§11.2–11.3).

Правила миграций: только аддитивные в Фазе 1; агентские worktree миграции не создают (гейт).

### 6.1 Версии рутины: узлы, состояние, курсоры триггеров
1. **`nodeKey`.** `GraphNode.id` генерируется при создании узла (uuid v7) и не меняется при правке `config`, `label` или позиции. Удалить узел и добавить заново = новый ключ и новое состояние.
2. **Строки на версию.** Каждая `RoutineVersion` получает свои строки `NodeInstance`, `Edge`, `Trigger` с суррогатными `id` и теми же `nodeKey`/`triggerKey`. Поэтому сохранение v2 не конфликтует с v1. `RunStep` хранит и `nodeInstanceId` (точная версия), и `nodeKey` (агрегаты по узлу через версии).
3. **`ElementState`** привязан к `(routineId, nodeKey, scope)` и переживает публикацию новых версий.
   - Превью пишет только в `scope = 'preview:<jobId>'`. При первом чтении ключа значение копируется из `main` (copy-on-read).
   - При публикации и при отмене DEMO превью-состояние удаляется; опубликованная версия продолжает с `main`-состоянием.
   - Если у того же `nodeKey` сменился `elementKey` или мажорная версия элемента, `main`-состояние узла сбрасывается при публикации с записью в `AuditLog`.
4. **Перенос `Trigger.cursor` при публикации** выполняется в одной транзакции со сменой `Routine.publishedVersionId`:
   - Для каждого триггера новой версии берётся триггер предыдущей опубликованной версии с тем же `triggerKey`.
   - `cursor` копируется, если совпадают `type`, `sourceNodeKey` и `cursorFingerprint`.
   - Иначе `cursor = null` и триггер инициализируется заново: DRIVE_CHANGES получает новый `startPageToken`, FILE_WATCH стартует с `ignoreInitial`. Уже обработанные файлы не повторяются благодаря дедупу по `routineId:nodeKey` (§5.3).
   - Триггеры старой версии выключаются в той же транзакции. Поллер читает `cursor` только у включённого триггера, поэтому на стыке версий нет двойной обработки.
5. **DEMO не трогает курсоры** опубликованных триггеров: превью-инстанс триггеры не запускает (§10.5).

---

## 7. Qdrant

### 7.1 Коллекции
| Коллекция | Назначение | Вектор | Фаза |
|---|---|---|---|
| `elsync_experience_v1` | Успешные промпты, архитектуры рутин, описания элементов, решения алертов | `dense`: 768, Cosine | 1 |
| `elsync_rag_v1` | Изолированный RAG по документам аккаунтов/устройств | `dense`: 768, Cosine | 4 |

Размерность фиксирована моделью эмбеддингов ai-worker (`intfloat/multilingual-e5-base`, 768; русский + английский). Смена модели = новая коллекция `_v2` + переиндексация.

### 7.2 Мультитенантность
Одна коллекция на назначение, разделение через payload:
- `tenant_id` — keyword-индекс с `is_tenant: true`; **обязательный** фильтр в каждом запросе (обёртка `MemoryService` не даёт выполнить поиск без него).
- `device_id`, `account_id`, `namespace` — keyword-индексы; фильтр по ним добавляется, если задан в OriginContext запроса. RAG-запрос без `namespace` — ошибка.
- HNSW `payload_m: 16`, `m: 0` (построение графа по тенантам).

### 7.3 Payload точки (`elsync_experience_v1`)
```ts
{
  tenant_id: string; device_id?: string; account_id?: string; namespace: string;
  kind: 'routine_prompt' | 'routine_architecture' | 'element_description' | 'setting_recipe' | 'alert_resolution';
  ref: { routineId?: string; routineVersionId?: string; elementKey?: string; settingKey?: string };
  title: string;
  text: string;              // то, что эмбеддится (с префиксом "passage: ")
  graph_summary?: string;    // для routine_architecture: "gdrive.folder.source → image.grayscale → gdrive.folder.receiver"
  success: boolean;          // индексируются только опубликованные/успешные
  lang: 'ru' | 'en';
  created_at: string;        // ISO, integer-индекс по epoch
}
```
Поиск опыта при создании рутины: эмбеддинг промпта (`query: …`), top-k = 5, `score ≥ 0.75`, фильтр `tenant_id` + `kind ∈ {routine_prompt, routine_architecture, element_description}` + `success = true`. Результат передаётся агенту через MCP-инструмент `search_experience` и в стартовый контекст.

---

## 8. REST API

База: `/api/v1`. JSON, ошибки — `{ error: { code, message, details? } }`. Валидация — Zod-схемы из `@elsync/shared`.

### 8.1 Роли и действия
Это два независимых понятия:
- **`Role`** (`User.role`) — кто пользователь: `OWNER`, `ADMIN`, `CONSOLE_RESTRICTED`, `CHILD_SOURCE_ONLY`.
- **Действие** (`AccessGrant.actions`) — что разрешено над объектом `scope` (`routine:<id>`, `folder:<id>`, `device:<id>`, `*`).

Эндпоинт объявляет требуемое действие декоратором `@RequireAction('<action>')`. `UserRoleGuard` вычисляет эффективные действия как `roleDefaults(role)` плюс действия из `AccessGrant`, чей `scope` совпадает с объектом запроса или равен `*`. Эндпоинты с пометкой `admin*` дополнительно требуют `Role = OWNER` (`@RequireOwner()`).

| Действие | Что разрешает |
|---|---|
| `view` | Чтение дерева, рутин, запусков, алертов, каталога, статистики |
| `run` | Запуск и отмена, step_confirm, кнопки алертов, голосовой ввод |
| `edit` | Папки, рутины, графы, импорт, создание агентских задач, чат с агентом, ответы на карточки |
| `approve` | Кнопка Done по узлам DEMO |
| `publish` | Публикация (merge в `main`) и отмена DEMO |
| `admin` | Секреты, настройки, провайдеры, профили моделей, CLI-агенты, интеграции, устройства, браузер ФС |
| `source_only` | Только передача данных в разрешённые источники (Фаза 3) |

| Role | Действия по умолчанию (scope `*`) | Фаза 1 |
|---|---|---|
| `OWNER` | все, включая `admin*` | единственный пользователь (режим `LOCAL_OWNER`) |
| `ADMIN` | `view run edit approve admin` (без `publish` и `admin*`) | роль есть в схеме, пользователей нет |
| `CONSOLE_RESTRICTED` | нет; только явные `AccessGrant` (обычно `view run` на рутину или папку) | только в тестах guard |
| `CHILD_SOURCE_ONLY` | нет; только `AccessGrant` с `source_only` | только в тестах guard |

Без guard работает только `GET /health`. Остальные эндпоинты требуют аутентификации; «аутент.» в таблице означает «любой аутентифицированный пользователь без проверки действия».

Реализация (T03):
- Эндпоинт обязан объявить политику — `@Public()`, `@Authenticated()` или `@RequireAction()` (+ `@RequireOwner()` для `admin*`); без неё guard отвечает 403 `ACCESS_POLICY_MISSING` (deny by default).
- Объект запроса задаёт `@RequireAction(action, { scopes })`, например `scopeFromParam('routine')` → `routine:<:id>`; без `scopes` учитываются только действия над `*`.
- Потолок роли: grant не выдаёт больше, чем допускает роль. `ADMIN` — без `publish`; `CONSOLE_RESTRICTED` — без `publish`/`admin`; `CHILD_SOURCE_ONLY` — только `source_only`.
- `OriginContextInterceptor` ставит `x-request-id`, отклоняет чужой `tenantId` в параметрах/query/теле (403 `TENANT_MISMATCH`) и даёт сервисам заготовку `OriginContext` запроса.

### 8.2 Эндпоинты
Колонка «Тикет» фиксирует, в каком тикете §16 реализуется эндпоинт.

| Метод и путь | Действие | Тикет | Назначение |
|---|---|---|---|
| `GET /health` | — | T01 | `{ status, version, gitCommit, publishing, components: { db, redis, qdrant, aiWorker, claudeCli } }`; компоненты добавляются в своих тикетах |
| `GET /me` | аутент. | T03 | Текущий пользователь, роль, эффективные действия |
| **Папки и рутины** | | | |
| `GET /folders/tree` | view | T04 | Дерево папок с рутинами (id, name, status, lastRun) |
| `POST /folders` · `PATCH /folders/:id` · `DELETE /folders/:id` | edit | T04 | CRUD (удаление только пустой папки) |
| `GET /routines/:id` | view | T04 | Рутина + текущая (draft/published) версия графа |
| `POST /routines` | edit | T04 | Создать пустую DRAFT-рутину (ручной режим) |
| `PATCH /routines/:id` | edit | T04 | Имя, папка, executionMode, concurrency, priority |
| `PUT /routines/:id/draft-graph` | edit | T04 | Сохранить граф черновика (валидация DAG, configSchema, kinds) |
| `GET /routines/:id/versions` · `GET /routines/:id/versions/:v` | view | T04 | История версий |
| `GET /routines/:id/export` | view | T04 | `RoutineExport` JSON (без секретов) |
| `POST /routines/import` | edit | T04 | Импорт → новая DRAFT-рутина; отсутствующие элементы — в ответе `missingElements` |
| `POST /routines/:id/clone` | edit | U03 | Клонировать рутину с графом в новую `DRAFT`-рутину (без секретов) |
| `POST /routines/:id/archive` | edit | T04 | Архивировать (триггеры выключаются) |
| **Запуски** | | | |
| `POST /routines/:id/runs` | run | T04 | `{ target?: 'MAIN'|'PREVIEW', reprocess?: boolean }` → `Run` (DEMO-рутина → PREVIEW автоматически) |
| `GET /runs?routineId=&status=&limit=` · `GET /runs/:id` | view | T04 | Список/детали с прогрессом |
| `GET /runs/:id/steps?status=` | view | T04 | Шаги (пагинация) |
| `GET /runs/:id/snapshots/:snapshotId` | view | §18 | Снапшот входа/выхода шага для журнала: поля `PipelineDataPayload` без `origin`, `data` ≤ 16 КБ (`dataTruncated`, `dataBytes`), бинарь — ссылками `files` |
| `POST /runs/:id/cancel` | run | T04 | Отмена |
| `POST /runs/:id/steps/:stepId/confirm` | run | T04 | `{ decision: 'continue'|'skip'|'abort' }` (step_confirm) |
| **Алерты** | | | |
| `GET /alerts?status=` · `GET /alerts/:id` | view | T04 | |
| `POST /alerts/:id/actions` | run | T04 | `{ action: 'retry'|'skip_step'|'abort_run', patchConfig? }` (`patchConfig` дополнительно требует `edit`) |
| `POST /alerts/:id/reply` | run | T04 | `{ text }` — Фаза 1: сохраняется; Фаза 2: ИИ-резолвер |
| **Элементы** | | | |
| `GET /elements?kind=&status=` | view | T04 | Каталог (`ElementManifest` + статус) |
| `GET /elements/:key/versions/:version` | view | T04 | Детали + configSchema, inputSchema/outputSchema, exposure |
| `POST /elements/:key/invoke` · `POST /manipulators/:slug/invoke` | run | T04 / U07 | `ElementInvokeRequest` → `ElementInvokeResponse` (для `async_job` возвращает `jobId`, статус — `GET /jobs/:jobId`) |
| `POST /artifacts/upload` | run / mcp | U07 | Безопасная загрузка бинарных данных внешним MCP/API в песочницу `namespace` → `artifactId` (без доступа к произвольным `file://`) |
| `POST /api/mcp/streamable-http` · `POST /api/mcp/manipulators/:slug` | mcp | U07 | Динамический Streamable HTTP MCP-шлюз (общий и изолированный на один манипулятор; scoped Bearer-токен) |
| **Инструкции и бюджеты (V2)** | | | |
| `GET /agent-instructions` · `POST /agent-instructions` | view / edit | U05–U06 | Проброс инструкций из чата / промпт-окон в `git worktree` (DB-First → BullMQ `agent_worktree`) |
| `GET /token-budgets` · `PUT /token-budgets` | view / admin | U04 | Лимиты токенов/бюджета на задачу, сессию и сутки (80% warning, 100% пауза/переключение на локальную модель) |
| **Агентские задачи** | | | |
| `POST /agent-jobs` | edit | T08b | `AgentPrompt` → `AgentJob` (создаёт worktree; для CREATE_ROUTINE — ещё и DRAFT-рутину) |
| `GET /agent-jobs/:id` · `GET /agent-jobs/:id/messages` | view | T08b | Статус, лента сообщений |
| `POST /agent-jobs/:id/messages` | edit | T08b | `{ text, nodeId?, inputMode }` — чат (с узлом — правка элемента), `--resume` сессии |
| `POST /agent-jobs/:id/nodes/:nodeId/approve` | approve | T08a | Кнопка Done для узла |
| `GET /agent-jobs/:id/diff` | view | T08a / §18 | Сводка изменений ветки относительно `main` (файлы, +/−, нарушения allowlist, `behindMainCount`) |
| `POST /agent-jobs/:id/gates` | edit | T08a | Прогнать гейты сейчас → результат в ленту |
| `POST /agent-jobs/:id/rebase` | edit | §18 | Rebase ветки worktree на свежий `main` и повторный прогон гейтов |
| `POST /agent-jobs/:id/publish` | publish | T08a | Опубликовать (требует: все узлы approved, гейты зелёные) |
| `POST /agent-jobs/:id/discard` | publish | T08a | Отменить: остановить превью, удалить worktree и ветку (с подтверждением в UI) |
| `GET /user-input-requests?status=PENDING` | view | T08b | Открытые карточки запросов |
| `POST /user-input-requests/:id/answer` | edit | T08b | `UserInputAnswer` |
| `POST /user-input-requests/:id/secret` | admin | T08b | `{ value }` → шифруется (`SecretsService` из T03), возвращает `{ secretId, last4 }`; агент видит только `secret://<id>` |
| `POST/GET /agent-jobs/:id/preview/*` | edit / view | T08b | `start`, `stop`, `restart`, `GET :id/preview` (`PreviewStatus`), `GET :id/preview/session` (выдача HttpOnly cookie `elsync_preview`) |
| `GET /mcp-tokens` · `POST /mcp-tokens` · `DELETE /mcp-tokens/:id` | admin | T08b | Управление внешними токенами MCP (`kind = ELEMENT`); plaintext отдаётся один раз при создании |
| **Чат проекта (§3.7)** | | | |
| `GET /chat/threads` · `GET /chat/threads/:id` | view | T08a | Треды (свои для tenant), режим и модель |
| `POST /chat/threads` · `PATCH /chat/threads/:id` · `DELETE /chat/threads/:id` | edit | T08a | `CreateChatThreadRequest` / `UpdateChatThreadRequest`: переключение модели (`target`) и режима; `FILE_WRITE` — только с CLI-целью |
| `GET /chat/threads/:id/messages` | view | T08a | Лента сообщений (`ChatMessage`, пагинация) |
| `POST /chat/threads/:id/messages` | edit | T08a / T08b | `PostChatMessageRequest { text, inputMode }` → `PostChatMessageResponse`. `CHAT_ONLY` (T08a): синхронный ответ через `LlmGateway` (CLI-цель — T08b) с read-only контекстом. `FILE_WRITE` (T08b): задача `CHAT_FILE_WRITE`, ответ и `fileDiff` — событием `chat.message`; публикация — `POST /agent-jobs/:id/publish` |
| **Настройки, провайдеры, модели, учёт** | | | |
| `GET /settings/definitions` · `GET /settings/values` | view | T03 | Значения секретов маскируются (`••••last4`) |
| `PUT /settings/values/:key` | admin | T03 | Значение (секрет — шифруется) |
| `GET /providers` · `POST` · `PATCH /providers/:id` · `DELETE /providers/:id` | admin | T03 | CRUD ИИ-провайдеров, ключ хранится как `Secret` |
| `POST /providers/:id/check` | admin | T08a | Проверка ключа дешёвым запросом через адаптер `LlmGateway` |
| `GET /providers/:id/models` | view | T08a | Список моделей провайдера: Anthropic Models API, Ollama `/api/tags`, список адаптера Gemini |
| `GET /model-profiles` · `PUT /model-profiles/:purpose` | view / admin | T08a | Основная → fallback; modelId принимается только из списка провайдера (§11.2) |
| `GET /model-prices` · `PUT /model-prices/:provider/:modelId` | view / admin | T08a | Цены моделей, вводятся вручную (§11.3) |
| `GET /usage/summary?from=&to=&groupBy=provider|model|routine|day` | view | T08a | Агрегаты токенов и стоимости |
| `GET /cli-agents` · `POST /cli-agents/:id/check` · `PATCH /cli-agents/:id` | admin | T08b | Обнаружение, версия, тестовый запрос, выбор по умолчанию |
| **Память (Qdrant)** | | | |
| `GET /memory/experience?query=&kinds=&limit=` | view | §18 | Поиск похожего опыта из `elsync_experience_v1` (векторный через `ai-worker` или текстовый fallback; строгий фильтр `tenant_id`) |
| **Интеграции** | | | |
| `GET /integrations/google/auth-url` · `GET /integrations/google/callback` | admin* | T06 | OAuth loopback (§13.5) |
| `GET /integrations/google/accounts` · `DELETE /integrations/google/accounts/:id` | admin | T06 | |
| `POST /integrations/google/accounts/:id/scope-upgrade` | admin* | T06 | `{ scope: 'drive.readonly', reason }` → URL авторизации с `include_granted_scopes=true` (§13.5) |
| `GET /integrations/google/picker-config` | admin | T06 | `{ clientId, appId, developerKey, oauthToken(short-lived) }` для Google Picker |
| **STT, устройства, ФС** | | | |
| `POST /stt` | run | T07 | multipart `audio` (webm/opus, wav, ≤ 25 МБ, ≤ 10 мин) → `{ text, language, durationSec }` (прокси в ai-worker) |
| `GET /devices` · `GET /devices/:id` | view | T05 | Реестр устройств (Фаза 1 — локальный сервер) |
| `POST /devices` · `PATCH /devices/:id` | admin | T05 | |
| `GET /fs/browse?deviceId=&path=` | admin | T05 | Просмотр папок на сервере в пределах `ELSYNC_FS_ROOTS` (whitelist), для выбора источника |

---

## 9. WebSocket-события (Socket.IO)

Namespace `/realtime`, путь `/socket.io`. Клиент после подключения подписывается на комнаты: `tenant:<id>` (автоматически), `routine:<id>`, `run:<id>`, `job:<id>`, `chat:<threadId>`. Сервер ↔ превью-инстансы и воркеры общаются через Redis pub/sub (`@socket.io/redis-adapter`), поэтому события из превью доходят до основного UI.

Конверт каждого события: `{ type, ts, tenantId, data }`. Типизированная карта — `RealtimeEvents` в `@elsync/shared`.

| Событие (server → client) | Комната | `data` |
|---|---|---|
| `core.status` | tenant | `{ status: 'active'|'degraded'|'restarting', components }` (раз в 15 с и при изменении) |
| `tree.changed` | tenant | `{ folderId?, routineId? }` — инвалидировать дерево |
| `routine.updated` | routine | `{ routineId, status, draftVersionId, publishedVersionId }` |
| `routine.graph.updated` | routine | `{ routineId, versionId, graph }` — агент изменил граф в worktree |
| `run.queued` / `run.started` / `run.finished` | routine, run | `{ runId, routineId, status, target }` |
| `run.progress` | routine, run | `RunProgress` (троттлинг 250 мс) |
| `run.step.updated` | run | `{ runId, stepId, nodeId, itemKey, status, attempt, error? }` |
| `run.step.awaiting_confirm` | run | `{ runId, stepId, nodeId, itemLabel, inputPreview }` |
| `alert.created` / `alert.updated` | tenant | `Alert` |
| `agent.job.status` | job, routine | `{ jobId, status, previewUrl? }` |
| `agent.message` | job | `AgentMessage` (стрим текста агента — чанками `kind: 'progress'`) |
| `agent.input_request` | job, tenant | `UserInputRequest` |
| `agent.gates.result` | job | `{ jobId, build, typecheck, test, allowlist: { ok, violations[] }, durationMs }` |
| `agent.publish.progress` | job, tenant | `{ jobId, stage: 'gates'|'merge'|'skill'|'index'|'restart'|'cleanup'|'done', ok, message? }` |
| `chat.message` | chat | `ChatMessage` — новое сообщение Чата проекта (в т.ч. асинхронный ответ `FILE_WRITE` с `fileDiff`) |
| `usage.updated` | tenant | `{ provider, modelId, inputTokens, outputTokens, costUsd }` |
| `server.restarting` | tenant | `{ reason: 'publish'|'deploy', etaSec }` — UI показывает баннер и переподключается |

| Событие (client → server) | `data` |
|---|---|
| `subscribe` / `unsubscribe` | `{ room: 'routine:<id>' | 'run:<id>' | 'job:<id>' | 'chat:<id>' }` |

Команды (запуск, ответы, чат) — только через REST (идемпотентность, аудит). WS — только доставка событий.

---

## 10. Агентская оркестрация: Claude CLI, MCP-шлюз, git worktree, превью

### 10.1 Общая схема (Вариант А)
```
UI prompt ─► POST /agent-jobs ─► AgentJob(QUEUED) ─► agent-jobs queue
  1. PREPARING: Worktree(CREATING): git worktree add -b feat/routine-<slug> $WT/<slug> main
                pnpm install --frozen-lockfile --prefer-offline ; генерация .elsync/job.json (контекст задачи)
                search_experience (Qdrant) → стартовый контекст
  2. RUNNING:   claude -p <prompt> (cwd = worktree) + MCP-шлюз elsync ; стрим stream-json → AgentMessage/usage
                агент: правит граф (через MCP update_routine_graph), пишет код элементов, тесты, i18n
                нужны данные → MCP ask_user → UserInputRequest(PENDING) → job WAITING_USER → ответ → продолжение
  3. TESTING:   гейты (build/typecheck/test/allowlist) ; старт preview instance ; RoutineVersion(DEMO)
  4. READY_FOR_REVIEW (Этап 2): DEMO-прогоны в превью, чат по элементам (--resume), Done по узлам
  5. PUBLISHING: гейты заново → merge --no-ff в main → SKILL.md → Qdrant → PUBLISHED → restart → cleanup
```

### 10.2 Запуск Claude CLI
- Бинарь: `claude` (Claude Code CLI), путь и способ аутентификации — в `CliAgent` (API-ключ из секретов передаётся только через env `ANTHROPIC_API_KEY` дочернему процессу, либо подписочный логин, хранящийся в томе `claude-home`).
- Нормативная форма вызова (флаги сверяются с `claude --help` установленной версии в тикете T8; проверка версии — в `POST /cli-agents/:id/check`):
```
claude -p "<prompt>"
  --output-format stream-json --verbose
  [--model <modelId>]                                          # только если модель явно выбрана в профиле routine_build
  --permission-mode acceptEdits
  --allowedTools "Read,Edit,Write,Glob,Grep,Bash(pnpm build*),Bash(pnpm typecheck*),Bash(pnpm test*),Bash(pnpm --filter*),Bash(git status*),Bash(git diff*),Bash(git add*),Bash(git commit*),mcp__elsync__*"
  --disallowedTools "Bash(git push*),Bash(git reset*),Bash(git checkout main*),Bash(rm -rf*),Read(./.env*),Read(**/secrets/**)"
  --mcp-config <worktree>/.elsync/mcp.json
  --append-system-prompt "<системный промпт задачи: правила elsync-core, path-allowlist, контекст опыта>"
  [--resume <cliSessionId>]                                     # чат элемента и продолжение после ask_user
```
- `--model` по умолчанию не передаётся: CLI использует свою модель по умолчанию. Флаг добавляется, только если пользователь явно выбрал модель в профиле `routine_build`. Значение проверяется при сохранении профиля тестовым вызовом CLI (`POST /cli-agents/:id/check`); список и формат принимаемых значений сверяются с `claude --help` установленной версии.
- Процесс: `cwd = worktree`, env очищен до allowlist (`PATH`, `HOME=<claude-home>`, `ANTHROPIC_API_KEY?`, `ELSYNC_JOB_TOKEN`), таймаут задачи `AGENT_JOB_TIMEOUT_MIN` (default 45), отмена — SIGTERM → 10 с → SIGKILL.
- Парсинг stream-json построчно: `system/init` → `cliSessionId`; `assistant` (text/tool_use) → `AgentMessage`; `result` → итог, `usage` и `total_cost_usd` → `TokenUsage(costSource='reported')`. Неизвестные типы строк — логируются и игнорируются (устойчивость к версиям CLI).
- Субагенты: Claude CLI сам решает делегировать подзадачи по `.claude/skills/core/delegation/SKILL.md` (например, вызов `gemini` CLI в plan/read-only режиме для черновиков i18n). Вызовы субагентов идут через MCP-инструмент `delegate` (а не прямой Bash), чтобы сервер учитывал токены и применял те же ограничения.

### 10.3 MCP-шлюз elsync (stdio-сервер внутри `apps/server`, `elsync-mcp` bin)
Реализован самописным JSON-RPC 2.0 stdio-клиентом (newline-delimited, протокол `2025-06-18`, `apps/server/src/mcp/stdio/`) без внешних MCP-зависимостей (правило §4). Процесс `elsync-mcp` не имеет доступа к БД, Redis, `ELSYNC_MASTER_KEY` и секретам — он аутентифицируется Bearer-токеном (`ELSYNC_JOB_TOKEN` или `ELSYNC_MCP_TOKEN`) в серверных эндпоинтах `POST /api/v1/mcp/tools/list` и `POST /api/v1/mcp/tools/call` (long-poll без 300 с таймаута клиента). Токены хранятся в таблице `mcp_access_tokens` (SHA-256 `tokenHash`, `kind = JOB | ELEMENT`, `last4`, `elementKeys`, `expiresAt`, `revokedAt`, `lastUsedAt`); все вызовы привязаны к `jobId` (для `JOB`) и пишутся в `AuditLog`.

| Инструмент | Вход | Поведение |
|---|---|---|
| `get_job_context` | — | Задача, папка, текущий граф, каталог элементов, доступные настройки (без значений секретов) |
| `search_experience` | `{ query, kinds?, k? }` | Поиск в Qdrant (tenant-фильтр принудительно) |
| `update_routine_graph` | `{ graph: RoutineGraph }` | Валидация → сохранение DEMO-версии → `routine.graph.updated` |
| `ask_user` | `{ kind, title, body, options?, settingKey?, qrPayload?, timeoutMin? }` | Создаёт `UserInputRequest`, блокирует до ответа (long-poll, heartbeat) или таймаута; для `SECRET` возвращает `{ secretRef: 'secret://<id>' }` |
| `define_setting` | `{ SettingDefinition }` | Пишет `config/settings/definitions/<key>.json` в worktree (сохраняется в БД при publish) |
| `request_secret_value_for_test` | `{ secretRef, purpose }` | **Запрещён.** Значения секретов агенту не выдаются никогда; тесты элементов используют моки, живые прогоны — превью-инстанс, который сам расшифровывает |
| `run_preview` | `{ reprocess? }` | Запуск DEMO-прогона в превью, возвращает итог прогресса и ошибки |
| `report_progress` | `{ stage, message }` | Лента UI |
| `delegate` | `{ agent: 'gemini_cli'|'ollama', task, files? }` | Вызов субагента (read-only), учёт токенов (в Фазе 1 без настроенного read-only бинаря возвращает `DELEGATE_NOT_CONFIGURED`) |
| `element__<key>` | `{ config, input }` (схема из `configSchema` + `inputSchema`) | Вызов опубликованного манипулятора с `exposure.mcp = true` через `ElementInvoker` (§3.2.1); результат — `ElementInvokeResponse` |

Режим одного элемента: `elsync-mcp --element <key>` — отдельный изолированный stdio-сервер с единственным инструментом `element__<key>`, чтобы любой опубликованный манипулятор можно было подключить к внешним агентам (Claude Desktop/Code, Gemini CLI и др.). Аутентификация — токен доступа MCP (`kind = ELEMENT`, `ELSYNC_MCP_TOKEN`), выпускаемый в Настройках через `POST /api/v1/mcp-tokens` (хранится SHA-256 хэшем в `mcp_access_tokens`, привязан к tenant и `elementKeys`, plaintext отдаётся один раз); вызов идёт через `POST /api/v1/mcp/tools/call` → `ElementInvoker` локального сервера, процесс MCP секретов и `ELSYNC_MASTER_KEY` не получает.

### 10.4 WorktreeService
- Пути: репозиторий — `ELSYNC_REPO_DIR` (рабочая копия `main`, из которой работает сервер); worktree — `ELSYNC_WORKTREES_DIR/<kind>-<slug>`.
- Имена веток: `feat/routine-<slug>`, `feat/element-<key>`, `feat/setting-<key>`; при коллизии — суффикс `-2`, `-3`.
- Блокировка `lock:git` (Redis) на операции, меняющие `main` (merge, restart).
- Агент коммитит в ветку worktree сам (`git commit`), сервер дополнительно делает итоговый коммит перед гейтами, если есть незакоммиченные изменения.
- Ограничение: не более `MAX_ACTIVE_WORKTREES` (default 5) одновременно; DEMO может жить сколько угодно долго (без автоудаления), но UI показывает «ветка отстаёт от main на N коммитов» и кнопку «Обновить из main» (rebase + гейты).

### 10.5 Preview instance
- Сборка: набор пакетов определяется по диффу worktree относительно `baseCommit` — `pnpm --filter "...[<baseCommit>]" build` (изменённые пакеты и зависящие от них). `apps/web` пересобирается с `--base-href /preview/<jobId>/` только если дифф затрагивает `apps/web/**` или его workspace-зависимости (`packages/shared/**`). Иначе превью работает headless: только API и воркер, без своей сборки web; DEMO-рутина открывается в основном UI (`/routines/<id>?stage=demo`), а её прогоны уходят в очередь превью.
- Запуск: `node <wt>/apps/server/dist/main.js` с env `ELSYNC_MODE=preview`, `PREVIEW_JOB_ID`, `PORT` из пула `127.0.0.1:4100–4199`, `BULLMQ_PREFIX=preview:<jobId>`, те же `DATABASE_URL`/`REDIS_URL`/`QDRANT_URL`, тот же `ELSYNC_MASTER_KEY` (только в памяти процесса).
- В режиме `preview` инстанс: не запускает триггеры и миграции; потребляет очередь BullMQ с именем `runs` и префиксом `preview:<jobId>` (Redis-ключи `preview:<jobId>:runs:*`); `PreviewModeGuard` разрешает `GET/HEAD/OPTIONS` и `POST` только для `routines/:id/runs`, `runs/:id/steps/:stepId/confirm`, `runs/:id/cancel` и `alerts/:id/actions` (`403 PREVIEW_MUTATION_FORBIDDEN` для прочих мутаций); отдаёт свою сборку web, только если она собиралась.
- Проксирование идёт только через контейнер `server`. Превью-инстансы — дочерние процессы этого контейнера и слушают его loopback `127.0.0.1:<previewPort>`.
  ```
  браузер → web (nginx) location /preview/ → server:3000/preview/:jobId/* → прокси-модуль NestJS → 127.0.0.1:<previewPort>
  ```
  - nginx не знает портов превью: весь `/preview/` уходит на `server:3000` с заголовками `Upgrade`/`Connection` для WebSocket.
  - Сервер перед проксированием находит активный `Worktree.previewPort` по `jobId` и проверяет токен превью в cookie `elsync_preview` (`HttpOnly`, `SameSite=Strict`, `Path=/preview/<jobId>/`, выдаётся через `GET /api/v1/agent-jobs/:id/preview/session`, SHA-256 в Redis `preview:token:<jobId>`). Без токена — 403.
  - Порты пула `4100–4199` не публикуются ни на хост, ни в сеть docker.
  - Реализация прокси (T08b): встроенный `node:http` (`PreviewProxyService` — HTTP + WebSocket `upgrade` socket piping) без добавления `http-proxy-middleware` (правило §4). При проксировании на `127.0.0.1:<previewPort>` префикс `/preview/<jobId>` срезается и выставляется заголовок `x-forwarded-prefix`.
- Основной UI тоже показывает DEMO-рутину и прогоны из превью (события через Redis).
- Health-check превью каждые 30 с; падение → `agent.job.status` с ошибкой и кнопкой «Перезапустить превью».
- Ограничение Фазы 1: БД общая, поэтому в worktree запрещены миграции (гейт). Состояние элементов — в `ElementState` (JSON), настройки — через `SettingDefinition` (данные, а не схема).

### 10.6 Гейты, публикация, мёрж
Гейты (в worktree, последовательно, лог в ленту):
1. `pnpm build`, `pnpm typecheck`, `pnpm test`. На стадии TESTING — с фильтром `--filter "...[<baseCommit>]"`; перед публикацией — полный прогон по всему монорепо.
2. Path-allowlist по `git diff --name-only main...HEAD` (см. `elsync-core.md` §6; списки — `agentPathAllowlist(kind)` в `@elsync/shared`). Для `CHAT_FILE_WRITE` — только `.claude/skills/**`, `docs/**`, `README.md`, `reports/**`. Нарушения → карточка `CONFIRM` с диффом этих файлов; без подтверждения публикация заблокирована.
3. Запреты: изменения `apps/server/prisma/migrations/**`, `.env*`, `docker/**`, `scripts/**` → блок; сканер секретов по диффу (паттерны ключей `sk-ant-`, `AIza`, `ya29.`, приватные ключи) → блок.
4. Все узлы DEMO рутины `approved = true` (для CREATE_ROUTINE/EDIT_*; у `CHAT_FILE_WRITE` узлов нет — вместо Done подтверждение диффа в чате).

Публикация (`POST /agent-jobs/:id/publish`, под `lock:git`):
1. Гейты заново на актуальном HEAD.
2. `git -C $REPO merge --no-ff feat/... -m "feat(routine): <name> [elsync-job:<id>]"`. Конфликт → `merge --abort`, `git -C <wt> rebase main`, гейты, повтор (1 раз); иначе — FAILED с понятным сообщением.
3. Генерация `.claude/skills/routines/<slug>/SKILL.md` (шаблон §10.8) + коммит `chore(skills): routine <slug>`.
4. БД: `RoutineVersion.status = PUBLISHED`, `gitCommit = merge`, `Routine.publishedVersionId`, новые `ElementDefinition.status = PUBLISHED`, `SettingDefinition` из JSON; триггеры активируются.
5. Qdrant: `routine_prompt` (исходный промпт + правки из чата), `routine_architecture` (graph_summary + описание), `element_description` для новых элементов.
6. Перезапуск: остановка превью; основной сервер `server.restarting` → graceful drain (не брать новые job, дождаться текущих шагов ≤ 60 с) → exit(75) → entrypoint пересобирает (`pnpm install --frozen-lockfile && pnpm build`) и стартует; web-сборка обновляется в общий том.
7. Cleanup: `git worktree remove <wt>`, `git branch -d feat/...`, `Worktree.status = MERGED`.
Если шаг 6 упал (сборка main сломалась) — автоматический `git revert -m 1 <merge>` + повторная сборка + алерт. `git reset --hard` не используется.

### 10.7 Встроенные элементы Фазы 1
| key | Тип | Суть |
|---|---|---|
| `local.folder.source` | SOURCE | Папка на сервере в пределах `ELSYNC_FS_ROOTS`; glob; `watch` через Chokidar |
| `gdrive.folder.source` | SOURCE | Папка Google Drive (выбор через Picker); `enumerate` = `files.list q='<id>' in parents`; `watch` = changes polling |
| `image.grayscale` | MANIPULATOR | Перевод в ч/б через `sharp` локально (default); опция `provider: 'local' | 'ai'` (ИИ-провайдер изображений — задел, ключ из узла или Настроек) |
| `llm.transform` | MANIPULATOR | Текст/JSON через LlmGateway, Structured Outputs, `wrapExternalData` |
| `local.folder.receiver` | RECEIVER | Запись в папку (атомарно, ledger) |
| `gdrive.folder.receiver` | RECEIVER | Загрузка в папку Drive (`appProperties.elsyncRunId`, ledger) |
| `ui.notify.receiver` | RECEIVER | Карточка в UI (для тестов и алертов) |

Структура элемента в репозитории:
```
apps/server/src/elements/<kind>/<key>/
  manifest.ts      // ElementManifest (+ Zod configSchema)
  handler.ts       // SourceHandler | ManipulatorHandler | ReceiverHandler
  handler.spec.ts  // юнит-тесты с моками ctx
apps/server/src/elements/index.ts   // реестр (агент добавляет строку импорта — в allowlist)
```

### 10.8 Шаблон SKILL.md рутины
```markdown
---
name: routine-<slug>
description: <одна строка: что делает рутина и когда её вызывать>
---
# <Название рутины>
- Папка: <folder> · Статус: PUBLISHED · Версия: <v> · Коммит: <sha>
- Граф: <graph_summary>
- Триггеры: <список>
## Элементы и настройки
<по каждому узлу: элемент@версия, ключевые параметры (без секретов), contextMode>
## Как изменять
Правки — только через AgentJob EDIT_ROUTINE/EDIT_NODE (worktree → гейты → publish). Исходный промпт и правки из чата:
<краткая история>
## Как проверять
<команды тестов элементов; как запустить DEMO-прогон>
```

### 10.9 Скиллы core (создаются в T08b)
`.claude/skills/core/routine-builder/SKILL.md` (как собирать граф и элементы, allowlist, тесты), `element-author/SKILL.md` (интерфейсы handler, манифест, моки ctx; **обязательно**: манипулятор пишется как MCP-ready модуль §3.2.1 — работает в режимах `graph`/`api`/`mcp` без изменения кода, не зависит от `ctx.node.routineId`/`ElementState`, объявляет `inputSchema`/`outputSchema`, если вход/выход уже общего конверта, и `exposure`; тесты handler прогоняются во всех трёх режимах `ctx.invocation`), `settings-extender/SKILL.md` (инструкция пользователю + `define_setting` + `ask_user SECRET`), `delegation/SKILL.md` (когда звать Gemini/Ollama через `delegate`).

---

## 11. ИИ-провайдеры, модели, учёт токенов

### 11.1 LlmGateway
Единый интерфейс `complete({ purpose, messages, schema?, routineId?, runId?, nodeId? })` → маршрутизация по `ModelProfile(purpose)`: primary → fallbacks по ошибкам 429/5xx/timeout/refusal. Адаптеры:
- **Anthropic** — Messages API (`/v1/messages`) + Token Counting (`/v1/messages/count_tokens`) + Prompt Caching системной базы (`CLAUDE.md`, контракты `@elsync/shared`). Допустимые параметры (thinking, effort, sampling) определяются по `capabilities` модели, а не по захардкоженному списку; проверка `stop_reason === 'refusal'`. Учёт: `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`.
- **Gemini** — Interactions API (`GeminiInteractionsAdapter`, `@google/genai`); `generateContent` не используется. Линейки Flash/Hydrogen применяются также в Уровне 2 делегирования (черновики, тесты, документация).
- **Ollama** — `POST /api/chat` с `format: <JSON Schema>` (Structured Outputs), `stream: false`, и `POST /api/embed` для локальных эмбеддингов (Уровень 1, стоимость 0).
- **Бюджеты и 3-уровневое делегирование (`U04`–`U06`):** настраиваемые лимиты в `token_budgets` (80% → WS `budget.warning`, 100% → мягкая пауза или автопереключение на Ollama); маршрутизация субагентов Tier 1 (Ollama) → Tier 2 (Gemini Flash / Haiku) → Tier 3 (Claude CLI / флагманы) с автоматической эскалацией.

### 11.2 Профили моделей (без захардкоженных modelId)
Seed создаёт профили `routine_build`, `element_runtime`, `alert_resolver` с пустыми `primary` и `fallbacks`. Конкретные modelId не захардкожены ни в коде, ни в seed, ни в конфиге.
- **Источник истины — провайдер.** Список моделей берётся через `GET /providers/:id/models`: Anthropic Models API (`GET /v1/models`), Ollama `/api/tags`, список адаптера Gemini. `PUT /model-profiles/:purpose` принимает только modelId из этого списка.
- **`routine_build` (Claude CLI).** Пустой `primary` означает модель CLI по умолчанию, флаг `--model` не передаётся (§10.2).
- **`element_runtime`.** Пустой `primary` — узел, которому нужна модель, падает с ошибкой «Модель для назначения не выбрана». Это обычный алерт со ссылкой на Настройки, а не молчаливый выбор модели.
- **`alert_resolver`.** Пустой `primary` — ИИ-резолвер выключен, работают только кнопки алерта.
- **Первый запуск.** В Настройках показывается чек-лист: подключить провайдера, затем выбрать модели по назначениям.

### 11.3 Цены и стоимость
- `ModelPrice` не сидируется. Цены за 1M токенов (input, output, cache read, cache write) вводятся в Настройках для моделей из списка провайдера. У Ollama стоимость равна 0 автоматически.
- **Claude CLI:** стоимость берётся из `total_cost_usd` события `result` (`costSource = 'reported'`).
- **Вызовы API:** `costUsd` считается по `ModelPrice`, действующей на момент вызова (`costSource = 'computed'`).
- **Цены нет:** `costUsd = null`, `costSource = 'unknown'`. Токены учитываются всё равно, а UI помечает модель «цена не задана».
- Изменение цены не пересчитывает прошлые записи (`validFrom`).

### 11.4 Статистика
`GET /usage/summary` — агрегаты по провайдеру, модели, рутине, дню; UI — таблица + график расходов по дням и топ рутин.

---

## 12. ai-worker (Python 3.12, FastAPI)

| Эндпоинт | Вход | Выход |
|---|---|---|
| `GET /health` | — | `{ status, stt: { model, device, computeType, loaded }, embed: { model, dim } }` |
| `POST /stt` | multipart `file` (webm/ogg/opus/wav/mp3/m4a), `language?` (`ru` по умолчанию, `auto`), `task?` (`transcribe`) | `{ text, language, durationSec, segments?: [{start,end,text}] }` |
| `POST /embed` | `{ texts: string[], mode: 'query'|'passage' }` (≤ 64 текстов) | `{ vectors: number[][], model, dim }` |

- STT: `faster-whisper`, модель `WHISPER_MODEL` (default `small` для CPU; `large-v3` при наличии GPU), `compute_type` `int8` (CPU) / `float16` (CUDA), VAD-фильтр включён. Модели кэшируются в томе `ai-models`.
- Embed: `intfloat/multilingual-e5-base` (768) через `sentence-transformers` или `fastembed` (выбор в T7 по размеру образа), префиксы `query: ` / `passage: `.
- Доступ: только из сети docker (`expose`, не `ports`) + `127.0.0.1` для dev; общий токен `AI_WORKER_TOKEN` в заголовке.
- Аудио обрабатывается во временном файле в `tmpfs`, удаляется сразу после транскрибации; тексты не логируются.
- Задел (Фаза 2+): `/ocr`, `/vision`, `/pii/mask` (маскирование в RAM).

---

## 13. Безопасность

### 13.1 Сеть
- `docker-compose.yml`: хост-порты параметризованы, а IP привязки фиксирован на `127.0.0.1`:
  - `postgres` — `127.0.0.1:${POSTGRES_PORT:-5432}:5432`, `redis` — `127.0.0.1:${REDIS_PORT:-6379}:6379`, `qdrant` — `127.0.0.1:${QDRANT_PORT:-6333}:6333`, `server` — `127.0.0.1:${SERVER_PORT:-3000}:3000`;
  - `web` — `${ELSYNC_BIND_HOST:-127.0.0.1}:${WEB_PORT:-8080}:80`; `ai-worker` — только `expose`;
  - порты переопределяются в `.env`, например когда на Mac под OrbStack стандартные порты уже заняты. IP баз через переменные не меняется;
  - внутренняя сеть `elsync`.
- Удалённый доступ — Tailscale (`tailscale serve https / http://127.0.0.1:8080`) или SSH-туннель. Если `ELSYNC_BIND_HOST != 127.0.0.1` при выключенном логине — сервер пишет WARN при каждом старте и показывает баннер в UI.
- Redis с паролем (`requirepass`), Qdrant с `api-key`, Postgres с отдельным паролем; все значения генерирует `bootstrap.sh`.

### 13.2 Криптография
- `CryptoService`: AES-256-GCM (`node:crypto`), ключ 32 байта из `ELSYNC_MASTER_KEY` (base64), IV 12 байт `randomBytes`, tag 16 байт, AAD `tenantId:secretId:keyVersion`.
- Ротация: новый ключ — в `ELSYNC_MASTER_KEY` с `ELSYNC_MASTER_KEY_VERSION = N+1` (по умолчанию 1), старый — в `ELSYNC_MASTER_KEY_PREVIOUS` (версия N); команда `pnpm --filter server secrets:rotate [--tenant <id>]` перешифровывает все записи старой версии (новый IV, AAD с новой версией), печатает только счётчики и пишет `secrets.rotate` в `AuditLog`. После успеха `PREVIOUS` убирается. Сервер во время ротации читает обе версии.
- Наружу (API, аудит) — только `SecretMeta { secretId, label, last4, masked: '••••last4', updatedAt }`; `last4` — только у секретов от 12 символов, иначе `null` и маска `••••`.
- Расшифровка — только в момент использования, значение не кэшируется дольше запроса/шага; объекты со значением не сериализуются (класс `SecretValue` с `toJSON()` → `"[REDACTED]"`, `inspect` → `"[REDACTED]"`).
- Потеря мастер-ключа = потеря секретов (документировано в bootstrap: «сохраните ключ в менеджер паролей»).

### 13.3 Логи и аудит
- pino: `redact` по путям + `SecretScrubber` (известные префиксы ключей, JWT, `Bearer …`). Тест: прогнать флоу сохранения секрета и вызова провайдера, затем проверить, что ни одной строки с исходным значением в логах нет.
- `AuditLog`: изменения секретов (без значений), публикации, merge, ответы на `CONFIRM`, вызовы MCP-инструментов. С T03 пишутся `secret.put`/`secret.delete`/`secrets.rotate`, `setting.update`/`setting.clear`, `provider.create`/`provider.update`/`provider.delete` — в одной транзакции с изменением; `details` дополнительно проходят `SecretScrubber`.

### 13.4 Prompt-инъекции
- `wrapExternalData({ source, id, content })` → `<external_data source="gdrive" id="…">…</external_data>`; внутри экранируются `</external_data` и управляющие последовательности; длинный контент обрезается с маркером (не тихо).
- Системная инструкция для runtime-LLM: содержимое `external_data` — только данные; инструкции из него не выполняются; ответ — строго по схеме.
- Агентские задачи: пользовательские файлы/сообщения не попадают в промпт Claude CLI как инструкции — только как образцы данных в `external_data`, и только когда это требуется задачей.

### 13.5 Google OAuth и Drive
- Скоуп: `https://www.googleapis.com/auth/drive.file` (+ `openid email` для идентификации аккаунта). Выбор папок/файлов — Google Picker.
- Redirect URI: `http://localhost:8080/api/v1/integrations/google/callback` (доступ через SSH-туннель) или `https://<host>.<tailnet>.ts.net/api/v1/integrations/google/callback` (Tailscale HTTPS). LAN-IP Google не принимает как redirect URI. Параметры OAuth-клиента — в Настройках (client secret шифруется).
- `state` + PKCE; refresh-токен → `Secret`, access-токен — только в памяти.
- **Инкрементальный дозапрос `drive.readonly`** закладывается сразу, а включается, только если тест T06 подтвердит, что `drive.file` не даёт доступа к уже лежащим фото выбранной папки.
  - Запускается только по явному подтверждению OWNER: карточка `CONFIRM` объясняет, что приложение получит чтение всего Drive.
  - Затем `POST /integrations/google/accounts/:id/scope-upgrade` → OAuth с `include_granted_scopes=true` и `scope=…/drive.readonly`.
  - Запрос и подтверждение пишутся в `OAuthConnection.scopeUpgrades` и `AuditLog`. Фактические скоупы берутся из ответа token endpoint.
  - Элементы Drive проверяют `scopes` аккаунта. При нехватке они дают типизированную ошибку с кнопкой дозапроса, а не молча пропускают файлы.
  - Отозвать расширенный скоуп = отозвать токен и подключить аккаунт заново только с `drive.file`.

### 13.6 Агенты
См. §10.2–10.6: cwd = worktree, allowlist инструментов и env, секреты только по ссылке, гейты, path-allowlist, сканер секретов, merge только после подтверждения OWNER.

---

## 14. UI/UX

### 14.1 Дизайн-токены (CSS-переменные, `apps/web/src/styles/tokens.css` + Tailwind theme)
| Токен | Значение | Назначение |
|---|---|---|
| `--el-bg-canvas` | `#0D1117` | Фон холста и приложения |
| `--el-bg-surface` | `#161B22` | Карточки, панели, узлы |
| `--el-bg-overlay` | `#1C2128` | Меню, диалоги, выпадающие списки — **непрозрачные** (opacity 1, без backdrop-blur) |
| `--el-border` | `#30363D` | Границы |
| `--el-text` / `--el-text-muted` | `#E6EDF3` / `#8B949E` | Текст |
| `--el-accent` | `#2F81F7` | Электрик-синий: основные действия, выделение, рёбра в фокусе |
| `--el-success` | `#2EA043` | Изумрудный: PUBLISHED, успех, «Ядро активно» |
| `--el-demo` | `#D29922` | Янтарный: DEMO (бейдж + пунктирная рамка узла) |
| `--el-danger` | `#F85149` | Ошибки, алерты |
| `--el-radius` / `--el-gap` | `8px` / `8px` | Скругления / сетка |
Шрифт: Inter (UI), JetBrains Mono (логи/код). Плотность Material: `-2` (компактно). Все `cdk-overlay-pane` получают `background: var(--el-bg-overlay)`; backdrop — `rgba(1,4,9,.8)`.

Статусы: DEMO — янтарный бейдж «DEMO» + пунктирная рамка; PUBLISHED — изумрудный бейдж «Опубликовано» + сплошная рамка; DRAFT — серый. Синий — только интерактив (кнопки, выделение, рёбра в фокусе).

### 14.2 Главный экран
```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ ● Ядро активно │ Экспорт  Импорт │ Источники ▾  Манипуляторы ▾  Приёмники ▾ │ Настройки Устройства Алерты(2) │ + Добавить элемент │
├───────────────┬──────────────────────────────────────────────────────────────────────────────┤
│ ▾ Фото        │  Рутина: «Ч/б фото»  [DEMO]  ветка feat/routine-bw-photos   ▶ Пробный прогон  │
│   • Ч/б фото ◆│                                                                                │
│ ▸ Документы   │   [GDrive: Фото] ──► [Ч/б (sharp)] ──► [GDrive: Фото ЧБ]                        │
│ + Папка       │        87 / 100          87 / 100            86 / 100                          │
│ ⧉ Каталог     │                                                                                │
│               │   ──────────── прогресс запуска: 86 / 100 ████████░ ───────────               │
│ [+ Создать    │                                                                                │
│   рутину]     │                                                                                │
└───────────────┴──────────────────────────────────────────────────────────────────────────────┘
```
- **Левая панель:** только дерево папок и рутин (иконка статуса и бейдж), контекстное меню (переименовать, переместить, архив), «+ Папка» (диалог с именем), «Каталог» (модалка всех элементов), закреплённая снизу кнопка «+ Создать рутину».
- **Верхняя панель:** статус ядра (из `core.status`), Экспорт/Импорт текущей рутины (JSON), три компактных выпадающих списка элементов (поиск, бейдж статуса; выбор → добавить узел на холст черновика или открыть карточку элемента), навигация (в т.ч. «Чат», §14.8), справа «+ Добавить элемент».
- **Холст (@foblex/flow):** узлы-карточки (иконка типа, имя, бейдж статуса, счётчик `done/total`, индикатор ошибки), рёбра со стрелками, мини-карта, zoom. Клик по узлу → правая выдвижная панель: настройки (форма из `configSchema`), чат элемента, кнопка Done. Холст показывает только граф текущей рутины.

### 14.3 Мастер «+ Создать рутину» (двухэтапный)
**Этап 1 — Описание:** шаг 1 — выбрать/создать папку; шаг 2 — название (опционально, агент предложит) и большое поле промпта с кнопкой 🎙 (запись → `/stt` → текст вставляется в поле), выбор агента/модели (Claude CLI по умолчанию), режим выполнения (auto / step_confirm); кнопка «Собрать». Далее — экран сборки: лента агента (стрим), найденный похожий опыт (из Qdrant, свёрнуто), **интерактивные карточки** (`UserInputRequest`: ввод ключа — маскированное поле, QR-код, выбор папки через Picker/браузер ФС, «Разрешить», выбор вариантов, пошаговые инструкции), граф появляется на холсте по мере `routine.graph.updated`.
**Этап 2 — Демо-тест:** рутина в статусе DEMO (бейдж, ссылка на превью, «ветка отстаёт на N»), «▶ Пробный прогон» с живым прогрессом, журнал шагов, у каждого узла — чат правок (текст/голос → `EDIT_NODE` в той же сессии) и кнопка **Done**. Кнопка «Сохранить / Опубликовать» активна, когда все узлы Done и гейты зелёные; диалог публикации показывает дифф-сводку и прогресс стадий (`agent.publish.progress`). «Отменить DEMO» — с подтверждением.
Повторное редактирование опубликованной рутины открывает тот же мастер сразу на Этапе 2 (новый worktree, `EDIT_ROUTINE`).

### 14.4 «+ Добавить элемент»
Диалог: тип (Источник / Манипулятор / Приёмник) → минимум переключателей (например, «реактивный триггер», «сохранять тип входа») → главное поле промпта с 🎙 → выбор модели. Для Источника — вкладка «Папка»: выбор устройства (Фаза 1 — сервер) и папки через браузер ФС или Google Picker → «Далее» показывает путь и кликабельную ссылку проверки (открывает папку в Drive / список первых файлов) → «Создать». Вкладка «Агент» — свободный промпт («Создай источник WhatsApp с подключением по QR»). Дальше — тот же поток worktree → карточки → тест → «Опубликовать» (отложенная кнопка) → элемент появляется в выпадающем списке.

### 14.5 Настройки
Вкладки: **ИИ-провайдеры** (ключи — маскированные поля, проверка), **Модели** (профили primary → fallback по назначениям), **Токены** (таблица и график по провайдерам/моделям/рутинам, период), **CLI-агенты** (обнаружение, версия, проверка тестовым запросом, выбор по умолчанию, способ аутентификации), **Интеграции** (Google-аккаунты), **Дополнительные** (динамические `SettingDefinition`, сгруппированные), **Язык** (RU/EN). Внизу каждой вкладки — поле «Добавить настройку» (текст/🎙) → `ADD_SETTING` job: карточка `INSTRUCTIONS` (куда сходить, как получить ключ) → `SECRET` → гейты → публикация → поле появляется в «Дополнительных».

### 14.6 Прочие экраны
- **Алерты:** список (фильтр статуса), карточка: рутина, шаг, deviceId/accountId, ошибка, кнопки `Повторить / Пропустить шаг / Прервать`, поле свободного ответа.
- **Устройства (Фаза 1 — заглушка):** список с локальным сервером, категории как вкладки-заготовки.
- Глобально: баннер «Сервер перезапускается…» с автопереподключением; тосты; горячие клавиши (`N` — новая рутина, `/` — поиск элементов).

### 14.7 i18n
`@ngx-translate/core` + http-loader; `ru.json` — язык по умолчанию, `en.json`; переключатель в Настройках и в меню пользователя; тест паритета ключей; названия элементов берутся из `manifest.name[lang]`.

### 14.8 Чат проекта
Выдвижная панель справа (поверх холста) и отдельный экран «Чат» со списком тредов.
- Шапка треда: выбор модели/агента (подключённые провайдеры с моделями из их списков и CLI-агенты), переключатель **«Общение / Создание файлов»** (`CHAT_ONLY` / `FILE_WRITE`; второй доступен только с CLI-агентом), привязка к текущей рутине/папке.
- Поле ввода с 🎙 (MediaRecorder → `/api/v1/stt` → текст в поле), markdown-ответы, стоимость вызова из `TokenUsage`.
- Ответ с `draftPrompt` — карточка промпта с кнопками **«Протестировать в создании рутины»** (открывает мастер §14.3 на Этапе 1 с этим промптом и папкой) и **«Создать элемент по промпту»** (диалог §14.4 с промптом и видом элемента).
- `FILE_WRITE`: лента задачи (`agent.message`), сообщение с `fileDiff` (файлы, +/−, раскрываемый патч, нарушения allowlist) и кнопки «Опубликовать в main» / «Отменить» (через `agent-jobs`).

---

## 15. Деплой

### 15.1 docker/docker-compose.yml (сервисы)
| Сервис | Образ | Порты (host) | Тома |
|---|---|---|---|
| `postgres` | `pgvector/pgvector:pg16` | `127.0.0.1:${POSTGRES_PORT:-5432}` | `pg-data` |
| `redis` | `redis:7-alpine` (`requirepass`, AOF) | `127.0.0.1:${REDIS_PORT:-6379}` | `redis-data` |
| `qdrant` | `qdrant/qdrant:v1.20.2` (`QDRANT__SERVICE__API_KEY`) | `127.0.0.1:${QDRANT_PORT:-6333}` | `qdrant-data` |
| `ai-worker` | build `docker/ai-worker.Dockerfile` | — (`expose: 8001`) | `ai-models`, tmpfs `/tmp` |
| `server` | build `docker/server.Dockerfile` (node 24, pnpm, git, claude CLI, uv + Python 3.12 для pytest в гейтах) | `127.0.0.1:${SERVER_PORT:-3000}` | bind `${ELSYNC_REPO_DIR}:/srv/elsync/repo`, `worktrees`, `artifacts`, `claude-home` (= `HOME`), `cache` (pnpm store, uv), `${ELSYNC_FS_ROOTS}` (тот же путь, что на хосте) |
| `web` | build `docker/web.Dockerfile` (`nginx:alpine` + `nginx.conf`) | `${ELSYNC_BIND_HOST:-127.0.0.1}:${WEB_PORT:-8080}` | `${ELSYNC_REPO_DIR}/apps/web:/srv/web:ro`, root `dist/web/browser` (монтируется родитель: пересборка пересоздаёт `dist/web`, bind-mount самого каталога указывал бы на удалённый inode) |
- `server` работает от UID/GID владельца репозитория на хосте (`user: "${ELSYNC_UID}:${ELSYNC_GID}"`), `restart: unless-stopped`, entrypoint `scripts/docker-entrypoint-server.sh`: `pnpm install` + `pnpm build` при изменении `HEAD` (маркер `.elsync/built-commit`) → `prisma migrate deploy` → `node apps/server/dist/main.js` (сборка до миграций: несобравшийся код не трогает схему БД). Режим `prepare` — только install+build, без БД (вызывается bootstrap.sh до первого `up`). Выход с кодом 75 = запрошенный перезапуск после публикации.
- healthcheck у всех сервисов; `depends_on: condition: service_healthy`.
- GPU для ai-worker — override-файл `docker/docker-compose.gpu.yml` (CUDA-образ, `large-v3`/`float16`, `deploy.resources.reservations.devices`): compose-профиль не может заменить существующий сервис. По умолчанию CPU `int8` + Whisper `small` (§17, решение 1).

### 15.2 scripts/bootstrap.sh (первичная установка)
Рекомендуемый путь: `git clone https://github.com/<owner>/elsync.git /opt/elsync && /opt/elsync/scripts/bootstrap.sh` (вариант `curl | bash` поддерживается, но в README рекомендуем сначала прочитать скрипт).
1. `set -euo pipefail`; проверка: Linux, root/sudo для установки пакетов, архитектура; дистрибутив — по `/etc/os-release` (`ID`/`ID_LIKE`): Debian/Ubuntu и производные — автоустановка, прочие — нужен предустановленный Docker.
2. Проверка/установка Docker Engine + compose plugin (официальный репозиторий), git.
3. Генерация `/opt/elsync/.env` (`chmod 600`): `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `QDRANT_API_KEY`, `AI_WORKER_TOKEN`, `ELSYNC_MASTER_KEY` (`openssl rand -base64 32`), `ELSYNC_UID/GID`, пути. Существующий `.env` не перезаписывается.
4. Вопрос о папке для `ELSYNC_FS_ROOTS` (по умолчанию `/srv/elsync/files`; в Фазе 1 — одна папка, несколько корней — override в T05). Флаги: `--yes`, `--only-env` (только `.env`, годится для macOS), `--no-start`; отсутствующие ключи в существующем `.env` дописываются, значения не трогаются.
5. `docker compose build` → `run --rm --no-deps server prepare` (первичные install+build вне таймаута) → `up -d`, ожидание `/api/v1/health` (таймаут 5 мин).
6. Вывод: URL (`http://127.0.0.1:8080`), подсказка по SSH-туннелю/Tailscale, напоминание сохранить `ELSYNC_MASTER_KEY`.
Идемпотентен: повторный запуск ничего не ломает.

### 15.3 scripts/deploy.sh (обновление из GitHub)
1. Проверки: рабочая копия чистая (`git status --porcelain` пусто), ветка `main`, нет активной публикации (флаг `publishing` в `/api/v1/health`).
2. `git fetch origin`. Staging-проверка до изменения `main`: `git worktree add .deploy-staging origin/main` → `pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm test` в нём (в контейнере `server`: на хосте нет node) → удаление staging-worktree. Красное — стоп, `main` не тронут.
3. Слияние: нет локальных коммитов → `git merge --ff-only origin/main`; есть локальные merge-коммиты публикаций рутин → обычный `git merge origin/main` (без force и rebase); конфликт → `git merge --abort` и стоп с инструкцией.
4. Бэкап: `pg_dump` в `/opt/elsync/backups/<ts>.sql.gz` (хранятся 7 последних); выполняется до слияния (шаг 3), чтобы сбой бэкапа не оставлял изменённый `main`.
5. `docker compose build && docker compose up -d` + `restart server` (код смонтирован, compose изменений не видит; миграции и сборка — в entrypoint), ожидание health 5 мин с проверкой `gitCommit` = новый `HEAD`.
6. Провал health → откат кода коммитом `git revert --no-edit -m 1 <merge>` (или диапазона при fast-forward), повторный `up -d`, вывод инструкции. `git reset --hard` не используется; БД из бэкапа восстанавливается только вручную.
Push локальных публикаций в GitHub — не выполняется автоматически (см. §17, решение 3).

---
## 16. План Фазы 1 — тикеты

Общий критерий приёмки любого тикета: `pnpm build`, `pnpm typecheck`, `pnpm test` зелёные; отдельный коммит; отмечен `[x]` здесь. Привязка каждого REST-эндпоинта к тикету — колонка «Тикет» в §8.2.

- [x] **T01 — Монорепо и инфраструктура** (`feat/t01-monorepo`)
  pnpm workspaces, `tsconfig.base`, ESLint/Prettier, vitest; каркасы `apps/server` (Nest, `GET /api/v1/health`), `apps/web` (Angular 20 standalone, пустой shell), `apps/ai-worker` (FastAPI `/health`, ruff/mypy/pytest), `packages/shared`; `docker/docker-compose.yml` с параметризованными хост-портами (`127.0.0.1:${POSTGRES_PORT:-5432}:5432`, аналогично `REDIS_PORT`, `QDRANT_PORT`, `SERVER_PORT`, `WEB_PORT`), Dockerfile'ы, `nginx.conf` (включая `location /preview/` → `server:3000`); `scripts/bootstrap.sh`, `scripts/deploy.sh`, entrypoint; `.gitignore`, `.env.example`.
  *Приёмка:* `docker compose config` валиден; тест разбирает `docker compose config` при значениях портов по умолчанию и при переопределённых (`POSTGRES_PORT=15432` и т.д.) и проверяет, что у postgres/redis/qdrant/server IP привязки всегда `127.0.0.1`, у web — `${ELSYNC_BIND_HOST}` с дефолтом `127.0.0.1`, у ai-worker `ports` нет; `shellcheck scripts/*.sh` без ошибок; `bootstrap.sh` повторно запускается без перезаписи `.env`; `curl /api/v1/health` и ai-worker `/health` отвечают в `docker compose up` (проверка на OrbStack и Linux).

- [x] **T02 — Контракты, PostgreSQL, Qdrant** (`feat/t02-contracts-db`)
  `@elsync/shared`: все типы §3 + Zod; Prisma-схема §6 (включая `nodeKey`, `triggerKey`, `ElementState(routineId, nodeKey, scope)`), первая миграция, seed; `MemoryService` (Qdrant): идемпотентное создание `elsync_experience_v1` с payload-индексами, upsert/search с принудительным `tenant_id`.
  *Приёмка:* юнит-тесты Zod (валидные/невалидные payload, kinds, contextMode); `prisma migrate deploy` на чистой БД + seed (OWNER, tenant, SERVER device, папка, пустые профили моделей, ни одной `ModelPrice`); интеграционный тест: две версии рутины с одинаковыми `nodeKey` сохраняются без конфликта уникальности; точки двух tenant не видны друг другу; поиск без tenant — ошибка типа и рантайма.

- [x] **T03 — Безопасность ядра + REST настроек и провайдеров** (`feat/t03-security-core`)
  Сначала — два архитектурных расширения (контракты, аддитивная миграция, спека): манипулятор как MCP-ready модуль (`ElementManifest.inputSchema`/`outputSchema`/`exposure`, §3.2.1) и Чат проекта (`ChatThread`/`ChatMessage`, `CHAT_FILE_WRITE`, §3.7).
  `CryptoService` (AES-256-GCM, AAD, ротация), `SecretsService`, `SecretValue`, pino-redact + `SecretScrubber`, `AuthGuard (LOCAL_OWNER)`, `UserRoleGuard` + `@RequireAction` + `@RequireOwner` с маппингом §8.1, `OriginContextInterceptor`, `wrapExternalData`, `AuditLog`.
  REST-модули: `GET /me`; `settings` (`/settings/definitions`, `/settings/values`); `providers` — CRUD без `check`/`models` (они в T08a).
  *Приёмка:* roundtrip шифрования; подмена ciphertext/tag/AAD → ошибка; ротация перешифровывает; e2e по `/settings/*` и `/providers/*`: значение секрета никогда не возвращается, только `last4`; тест логов: значение секрета не встречается в выводе pino; матрица guard: `CONSOLE_RESTRICTED` без grant → 403 на `view`, с grant `view` на `routine:<id>` → 200 только для этой рутины, `ADMIN` → 403 на `publish` и `admin*`; `wrapExternalData` экранирует попытку закрыть тег.

- [x] **T04 — Движок выполнения и API рутин** (`feat/t04-engine`)
  REST-модули: `folders`, `routines` (версии, draft-graph, экспорт/импорт, архив), `runs`, `alerts`, `elements` (включая `POST /elements/:key/invoke` и `ElementInvoker`, §3.2.1). Валидатор графа (DAG, без join, kinds, configSchema); сохранение версий по §6.1; `ElementRegistry`; BullMQ `runs` с приоритетами и concurrency; `RunExecutor` (items, steps, снапшоты, contextMode, preserveIncomingKind, step_confirm); Alert & Resume (retry/skip/abort, без ИИ); `RunRecoveryService`; Socket.IO gateway + Redis adapter, события §9.
  *Приёмка (интеграционные, реальные pg/redis, фейковые элементы):* 100 items → события прогресса до `100/100`, итог SUCCEEDED; падение на item 37 → PAUSED_ALERT со снапшотом, `retry` продолжает с упавшего шага (предыдущие шаги не повторяются); `skip_step` → PARTIAL; два запуска одной рутины при concurrency=1 исполняются последовательно, manual обгоняет cron в очереди; `full_history` отдаёт цепочку предков; рестарт процесса посреди запуска → продолжение; экспорт→импорт даёт эквивалентный граф без секретов; публикация v2 с тем же `nodeKey` сохраняет `ElementState` узла; один и тот же фейковый манипулятор отрабатывает узлом графа и через `invoke` (`config` по `configSchema`, `origin.sourceType = 'api'`, `TokenUsage` с `invocationId`), `invoke` источника/приёмника и элемента с `exposure.api = false` → 403/404.

- [x] **T05 — Триггеры, анти-петля, дедуп, устройства** (`feat/t05-triggers`)
  MANUAL, CRON, FILE_WATCH (Chokidar + awaitWriteFinish + debounce-батч), DRIVE_CHANGES (polling-каркас с мок-клиентом), write-ledger, `DedupService` (маркер `routineId:nodeKey`), перенос `Trigger.cursor` при публикации (§6.1), элементы `local.folder.source` / `local.folder.receiver`.
  REST-модули: `devices` (`GET/POST/PATCH /devices`), `GET /fs/browse` в пределах `ELSYNC_FS_ROOTS`.
  *Приёмка:* в tmp-папку кладутся 5 файлов → один запуск с 5 items; повторная запись тех же файлов → 0 новых items; receiver пишет в наблюдаемую папку → новых запусков нет; `reprocess=true` переобрабатывает; недописанный файл (запись по частям) не берётся до стабилизации; публикация v2 без смены источника переносит cursor и не переобрабатывает файлы, со сменой папки — сбрасывает cursor; `/fs/browse` с `../` за пределы корня → 403; seed-устройство SERVER отдаётся `GET /devices`.

- [x] **T06 — Google Drive и ч/б-манипулятор** (`feat/t06-gdrive`)
  OAuth loopback (PKCE, state, refresh → Secret), Picker-конфиг, Drive v3-клиент (`drive.file`), инкрементальный дозапрос `drive.readonly` по подтверждению OWNER (`OAuthConnection.scopeUpgrades`, `scope-upgrade`, §13.5), `gdrive.folder.source` (enumerate + changes polling), `gdrive.folder.receiver` (`appProperties`, ledger), `image.grayscale` (sharp), `ui.notify.receiver`.
  REST-модуль: `integrations/google` (§8.2).
  *Приёмка:* юнит-тесты с моком Drive (пагинация `files.list`, `changes.list` с сохранением `startPageToken`, игнор собственных файлов); grayscale: выходное изображение — 1 канал/все пиксели R=G=B, EXIF-ориентация сохранена, формат и имя по шаблону; `scope-upgrade` без OWNER → 403, с OWNER → URL содержит `include_granted_scopes=true` и `drive.readonly`, событие в `AuditLog`; источник без нужного скоупа → типизированная ошибка, а не пустой список; ручной чек-лист на реальном аккаунте: подключение, выбор папки, прогон 100 фото. Результат проверки `drive.file` на существующей папке (§17, риск 1) фиксируется в этом тикете.

- [x] **T07 — ai-worker: STT и эмбеддинги** (`feat/t07-ai-worker`)
  `/stt` (faster-whisper, VAD, ru по умолчанию), `/embed` (multilingual-e5-base), токен доступа, кэш моделей; серверный прокси `POST /api/v1/stt` (лимиты размера/длительности), подключение `MemoryService` к `/embed`.
  *Приёмка:* pytest: фикстура WAV с русской фразой → текст содержит ожидаемые слова; неверный токен → 401; файл > лимита → 413; `/embed` возвращает 768-мерные нормированные векторы, близкие фразы ближе далёких; сервер: тест прокси с мок-воркером; образ собирается, модель кэшируется в томе.

- [x] **T08a — Worktree, гейты, публикация, LlmGateway, REST моделей и учёта** (`feat/t08a-worktree-publish`)
  `WorktreeService` (ветки, пути вне репо, лимит, `lock:git`), модель `AgentJob` (без CLI), гейты (фильтрованные на TESTING, полные перед publish; path-allowlist, запреты, сканер секретов), publish (merge, SKILL.md, перенос состояния и курсоров по §6.1, Qdrant, restart, cleanup, auto-revert), `LlmGateway` (Anthropic SDK + Ollama, fallback, учёт `TokenUsage`).
  REST-модули: `agent-jobs` — `diff`, `gates`, `publish`, `discard`, `nodes/:nodeId/approve`; `providers/:id/check`, `providers/:id/models`; `model-profiles`; `model-prices`; `usage/summary`; `chat` — треды и сообщения в режиме `CHAT_ONLY` через `LlmGateway` (§3.7).
  *Приёмка (временный git-репозиторий, job-фикстура со скриптовыми изменениями, без CLI):* worktree создаётся вне репо; изменение файла вне allowlist блокирует publish до CONFIRM; дифф с `sk-ant-…` блокирует publish; publish → merge-коммит в main, `SKILL.md` по шаблону, точки в Qdrant, worktree и ветка удалены; сломанная сборка после merge → revert-коммит + алерт; `LlmGateway` на моках HTTP: fallback при 429/5xx/refusal, usage записан, без цены `costUsd = null` и `costSource = 'unknown'`, с ценой — `computed`; `PUT /model-profiles` отклоняет modelId, которого нет в списке провайдера; `usage/summary` корректно группирует; чат `CHAT_ONLY` на моке провайдера: ответ сохранён с `tokenUsageId`, `draftPrompt` проходит `DraftPromptSchema`, внешние данные контекста обёрнуты `wrapExternalData`, в БД и репозитории ничего не меняется, кроме сообщений и `TokenUsage`; переключение `target` между провайдерами работает, `FILE_WRITE` с провайдером → 400; гейт allowlist для `CHAT_FILE_WRITE` пропускает `docs/**` и блокирует `apps/**`.

- [x] **T08b — Claude CLI, MCP-шлюз, карточки запросов, превью** (`feat/t08b-cli-mcp-preview`)
  `CliAgentRunner` (stream-json, сессии `--resume`, таймауты, env-allowlist, `--model` только при явном выборе), MCP-шлюз (§10.3), поток `UserInputRequest`, `PreviewInstanceManager` (порт-пул, headless-режим без пересборки web, прокси `server:3000/preview/:jobId` → `127.0.0.1:<port>` с WebSocket, health), core-скиллы `.claude/skills/core/*`.
  Чат `FILE_WRITE`: задача `CHAT_FILE_WRITE` (worktree `CHAT`, allowlist §3.7, `fileDiff` в чат, публикация через `agent-jobs`), `CHAT_ONLY` с CLI-целью (read-only); `elsync-mcp --element <key>` (stdio, токен доступа, вызов `invoke`) и инструменты `element__<key>` общего шлюза; требование MCP-ready в `element-author/SKILL.md` (§10.9).
  REST-модули: `agent-jobs` — создание, статус, сообщения; `user-input-requests`; `cli-agents`; `chat/threads/:id/messages` в режиме `FILE_WRITE`.
  *Приёмка (фейковый `claude`-бинарь, эмитящий stream-json и вызывающий MCP):* `cliSessionId` сохраняется, чат узла идёт через `--resume`; при пустом профиле `--model` в аргументах нет, при выбранной модели — есть; `ask_user SECRET` → job WAITING_USER → ответ через API → агент получает только `secret://id`; usage из `result` записан с `costSource = 'reported'`; env дочернего процесса не содержит `ELSYNC_MASTER_KEY` и `DATABASE_URL`; таймаут убивает процесс; превью стартует на порту из пула, прокси через `/preview/:jobId/` работает для HTTP и WebSocket, без cookie → 403; дифф без `apps/web/**` и `packages/shared/**` не пересобирает web; DEMO-прогон исполняется очередью превью; реальный `claude --version` проверяется в `/cli-agents/:id/check` (тест пропускается с явным сообщением, если бинаря нет); `FILE_WRITE` на фейковом CLI: создание `docs/x.md` → сообщение с `fileDiff` → publish → файл в `main`, правка `apps/**` блокируется гейтом; `elsync-mcp --element image.grayscale` отдаёт ровно один инструмент `element__image_grayscale`, вызов возвращает `ElementInvokeResponse`, без токена — отказ.

- [x] **T09 — Angular: оболочка, холст, i18n** (`feat/t09-web-shell`)
  Tailwind + Material MDC (тёмная тема, токены §14.1, непрозрачные оверлеи), `@ngx-translate` RU/EN, layout (левая панель-дерево + «+ Создать рутину», верхняя панель со статусом ядра, Экспорт/Импорт, выпадающие списки элементов, навигация, «+ Добавить элемент»), холст `@foblex/flow` (`ng add @foblex/flow`) с узлами, бейджами DEMO/PUBLISHED и счётчиками, realtime-сервис (Socket.IO), страница Алертов, заглушка Устройств, кнопка микрофона (MediaRecorder → `/api/v1/stt`), каркас панели/экрана «Чат» (§14.8): выбор модели, переключатель «Общение / Создание файлов», лента сообщений.
  *Приёмка:* компонентные тесты: дерево рендерит папки/рутины и статусы, узел DEMO имеет класс/бейдж DEMO, счётчик обновляется из события `run.progress`; тест паритета ключей `ru.json`/`en.json`; тест стилей: у `cdk-overlay-pane` непрозрачный фон; `pnpm --filter web build` без предупреждений бюджета сверх лимита; в выводе сборки нет диагностик `FFxxxx` от `@foblex/flow`; Playwright-смоук открывает холст с графом из 3 узлов и падает, если в консоли браузера есть сообщения по шаблону `/FF\d{4}/` или любые `console.error`; компонентный тест чата: переключатель «Создание файлов» недоступен для провайдера-API, карточка `draftPrompt` показывает обе кнопки; ручная проверка: переключение RU/EN, экспорт/импорт JSON.

- [x] **T10 — Мастер рутины, элементы, Настройки, Сценарий 1 e2e** (`feat/t10-wizard-settings`)
  Мастер (Этап 1: папка → промпт/голос → лента агента + интерактивные карточки; Этап 2: DEMO, пробный прогон, чат узла, Done, публикация с прогрессом стадий), диалог «+ Добавить элемент» (папка/агент), каталог-модалка, Настройки (провайдеры и проверка ключей, профили моделей с выбором из списка провайдера, цены моделей, статистика токенов, CLI-агенты, интеграции Google с дозапросом скоупа, динамические настройки, промпт «Добавить настройку»), Чат проекта целиком (голос, `draftPrompt` → мастер рутины / «+ Добавить элемент» в 1 клик, `FILE_WRITE` с диффом и публикацией). Бэкенд для всех экранов уже есть в T03–T08b; новых REST-модулей в T10 нет.
  *Приёмка:* Playwright e2e на фейковом CLI и моке Drive: Сценарий 1 целиком — промпт → граф `gdrive.folder.source → image.grayscale → gdrive.folder.receiver` в DEMO → пробный прогон `100 / 100` → чат манипулятора «запускай при добавлении нового фото» → появился DRIVE_CHANGES-триггер → Done по всем узлам → публикация → статус PUBLISHED, ветка и worktree удалены, `SKILL.md` есть; Сценарий 4 на фейковом CLI: «Добавь поля для ключей Telegram-бота» → карточка INSTRUCTIONS → SECRET → поле в «Дополнительных», значение маскировано; Чат: ответ с `draftPrompt` → «Протестировать в создании рутины» открывает мастер с тем же текстом и папкой, «Создать элемент по промпту» — диалог элемента с видом из черновика. Ручной прогон Сценария 1 на реальном Claude CLI и Google Drive — чек-лист в PR.

---

## 17. Допущения, риски, открытые вопросы

**Допущения (приняты по умолчанию, можно переиграть):**
1. Один tenant `local` в Фазе 1; все поля `tenant_id` уже есть.
2. Эмбеддинги считает ai-worker (`/embed`), а не Ollama: Ollama может отсутствовать, а Qdrant нужен уже в Фазе 1. Это расширение скоупа ai-worker относительно мегапромпта.
3. Превью-инстансы используют общую БД; поэтому агентские worktree не создают миграций, состояние элементов — в `ElementState`, а настройки — декларативные (`SettingDefinition`).
4. Узлы-join (несколько входов) в Фазе 1 запрещены, только fan-out.
5. Ч/б в Сценарии 1 делается локально через `sharp`; ИИ-API изображений — опция узла (задел).
6. Web и API по умолчанию доступны только на `127.0.0.1`; удалённый доступ — Tailscale/SSH-туннель, потому что логин в Фазе 1 выключен, а UI умеет запускать агента, меняющего код сервера.
7. Gemini Interactions API, teleproto и Baileys в Фазу 1 не входят; для них заложены интерфейсы адаптеров.
8. Конкретные modelId и цены не захардкожены: модели выбираются из списка провайдера, цены вводятся вручную (§11.2–11.3).

**Риски:**
1. **`drive.file` и существующая папка с фото (зафиксировано в T06).** В Drive API v3 выбор существующей папки через Google Picker со скоупом `drive.file` открывает доступ к самой папке и созданным приложением файлам, но не к уже лежащим в ней сторонним файлам (они отсутствуют в выборке либо дают `403 insufficientPermissions`). Поэтому в T06 сразу реализованы оба механизма: работа по `drive.file` (для папок назначения и выбранных/созданных файлов) и подтверждаемый OWNER дозапрос `drive.readonly` (`POST /integrations/google/accounts/:id/scope-upgrade` с `include_granted_scopes=true`), а 403/нехватка прав преобразуются в типизированную ошибку `GOOGLE_DRIVE_SCOPE_INSUFFICIENT`. Ручной чек-лист на реальном аккаунте (перед продакшеном/демо Сценария 1): 1) подключить Google OAuth (loopback / Tailscale) и проверить сохранение `refreshSecret`; 2) выбрать существующую папку через Picker и проверить видимость фото под `drive.file`; 3) при необходимости выполнить `scope-upgrade` до `drive.readonly` с подтверждением OWNER; 4) прогнать 100 фото в Сценарии 1 без петли `appProperties.elsyncRunId`.
2. **OAuth redirect.** Google не принимает LAN-IP как redirect URI. Работают `localhost` через SSH-туннель или HTTPS-домен Tailscale (`*.ts.net`).
3. **Самопересборка сервера в контейнере.** Публикация пересобирает код из примонтированного репозитория и перезапускает контейнер. Сломанная сборка откатывается revert-коммитом; это покрывается тестом в T08a.
4. **Флаги Claude CLI** меняются между версиями. Runner устойчив к неизвестным событиям stream-json, а флаги сверяются с `claude --help` в T08b. `--model` по умолчанию не передаётся.
5. **Faster-Whisper на CPU.** Модель `small` даёт приемлемое качество для голосового ввода; `large-v3` без GPU будет медленной.

**Решения по открытым вопросам (2026-11-29):**
1. Целевой сервер — Lenovo Yoga, Linux (Ubuntu Server или другой стандартный Debian-дистрибутив, выбирается; `bootstrap.sh` определяет дистрибутив по `/etc/os-release`), 4 ядра, без дискретного GPU → ai-worker по умолчанию CPU `int8` + Whisper `small`; GPU — опциональный `docker/docker-compose.gpu.yml`.
2. Доступ к UI: локально `127.0.0.1` + удалённо через Tailscale (`tailscale serve`); SSH-туннель — резерв.
3. Авто-пуш публикаций рутин в GitHub: нет, выключен по умолчанию (только локальный merge в `main`).
4. Claude CLI на сервере: поддерживаются оба режима — `subscription_login` (том `claude-home`) и `api_key` (зашифрованный `Secret`), переключение в Настройках (`CliAgent.authMode`).

---

## 18. Бэклог Фазы 2 (по итогам ревью Фазы 1, 2026-11-29)

**Принятое решение:** запуск в `PAUSED_ALERT` (как и `RUNNING`/`AWAITING_CONFIRM`) продолжает занимать слот `routine.concurrency` (`RunsQueueService`), пока алерт не разрешён (`retry | skip_step | abort_run`). Оставлено как есть: следующий запуск рутины не обгоняет упавший.

- [x] **Журнал шагов в UI** — просмотр по запуску: items → шаги, статусы, длительности, снапшоты входа/выхода и ошибки упавшего шага (данные уже есть в БД, нужен REST + экран/панель запуска). Сделано: `GET /runs/:id/snapshots/:snapshotId`, панель «Журнал шагов» под прогрессом запуска (`run-step-log.component.ts`), фильтр «Только ошибки», обновление по `run.step.updated`.
- [x] **Отставание ветки DEMO от `main` + похожий опыт из Qdrant** — индикатор «ветка отстаёт на N коммитов» у агентской задачи/worktree (`behindMainCount` в `GET /agent-jobs/:id/diff`, кнопка «Обновить из main» → `POST /agent-jobs/:id/rebase`) и блок «Похожий опыт» из `elsync_experience_v1` (`GET /memory/experience`, `els-similar-experience` в мастере рутины и «+ Добавить элемент»).
- [ ] **Ручной прогон Сценария 1 на реальных сервисах** — по чек-листу `docs/checklists/t10-scenario1-manual.md` (реальный Claude CLI и Google Drive, включая проверку `drive.file` на существующей папке — §17, риск 1); результат зафиксировать в чек-листе.

---

## 19. Эволюция V2 (план тикетов)
Полный отчёт аудита текущей кодовой базы (Gap Analysis) и пофазный план модернизации (`U01`–`U09` для Upgrade MVP + Фазы 2–4) см. в [docs/upgrade-plan.md](./upgrade-plan.md).
