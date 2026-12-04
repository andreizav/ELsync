import { z } from 'zod';
import {
  AgentJobStatusSchema,
  ChatAccessModeSchema,
  CliAgentKindSchema,
  InputModeSchema,
  PreviewLifecycleStatusSchema,
  type ChatAccessMode,
} from './agent.js';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema } from './common.js';
import { ElementKindSchema } from './element.js';
import { utf8ByteLength } from './payload.js';
import { NodeKindSchema } from './node.js';
import { ConsoleContextSchema, ConsoleScreenSchema, type ChatScopeTypeV3 } from './console.js';
import { ExecutionModeSchema } from './routine.js';
import { WorkflowGraphSchema } from './workflow.js';

/**
 * Чат проекта (§3.7, V3-11b): один режим — строго Read-Only (обсуждение, контекст проекта, черновики
 * промптов, вложения-документы). Разделения «Общение / Создание файлов» больше нет: любые изменения
 * файлов идут только через `agent_instructions` → git worktree (V3-19).
 * @deprecated V3-11b — значения колонки `chat_threads.mode` (в БД, не в API); снимается в V3-28.
 */
export const ChatModeSchema = z.enum(['CHAT_ONLY', 'FILE_WRITE']);
/** @deprecated V3-11b — см. `ChatModeSchema`. */
export type ChatMode = z.infer<typeof ChatModeSchema>;

/** Команды переключения режима доступа чата. */
export const CHAT_ACCESS_COMMANDS = { '/work': 'work', '/read': 'read' } as const;

/** `/work` или `/read` (целиком сообщение, регистр не важен) → режим; иначе `null`. */
export function parseChatAccessCommand(text: string): ChatAccessMode | null {
  const cmd = text.trim().toLowerCase();
  return cmd === '/work' || cmd === '/read' ? CHAT_ACCESS_COMMANDS[cmd] : null;
}

export const ChatRoleSchema = z.enum(['user', 'assistant', 'system']);

/**
 * V2 (U02): контекст треда — весь проект, рутина (`scopeId` = routineId) или элемент (elementKey).
 * @deprecated V2 — используйте `ChatScopeTypeV3Schema` (V3, снимается в V3-28).
 */
export const ChatScopeTypeSchema = z.enum(['PROJECT', 'ROUTINE', 'ELEMENT']);
/** @deprecated V2 — используйте `ChatScopeTypeV3` (V3, снимается в V3-28). */
export type ChatScopeType = z.infer<typeof ChatScopeTypeSchema>;

/** V2 (U02/U05): DB-First outbox ответа ассистента — INSERT `QUEUED` + один финальный UPDATE. */
export const OutboxStatusSchema = z.enum(['QUEUED', 'COMPLETED', 'FAILED']);
export type OutboxStatus = z.infer<typeof OutboxStatusSchema>;
export type ChatRole = z.infer<typeof ChatRoleSchema>;

const ModelIdSchema = z.string().min(1).max(200);

/**
 * Модель/агент треда, переключается прямо в чате:
 * - `provider` — подключённый ИИ-провайдер через `LlmGateway`; `modelId` — из списка провайдера (§11.2);
 * - `cli` — CLI-агент; без `modelId` используется модель CLI по умолчанию (`--model` не передаётся).
 */
export const ChatTargetSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('provider'), providerId: IdSchema, modelId: ModelIdSchema }),
  z.strictObject({
    type: z.literal('cli'),
    agent: CliAgentKindSchema,
    modelId: ModelIdSchema.optional(),
  }),
]);
export type ChatTarget = z.infer<typeof ChatTargetSchema>;

/** Цель черновика промпта: в какой мастер он передаётся в 1 клик. */
export const DraftPromptGoalSchema = z.enum(['ROUTINE', 'ELEMENT', 'WORKFLOW', 'NODE']);
export type DraftPromptGoal = z.infer<typeof DraftPromptGoalSchema>;

/**
 * Структурированный черновик готового промпта. Поля переносятся в `AgentPrompt`:
 * «Протестировать в создании сценария» → мастер «+ Создать сценарий» (`CREATE_WORKFLOW`),
 * «Создать узел по промпту» → «+ Добавить узел» (`CREATE_NODE`).
 */
export const DraftPromptSchema = z
  .strictObject({
    goal: DraftPromptGoalSchema,
    title: z.string().min(1).max(200),
    /** Лимит как у `AgentPrompt.text`. */
    text: z.string().min(1).max(20_000),
    /** Только NODE/ELEMENT (обязателен `nodeKind` или `elementKind`). */
    nodeKind: NodeKindSchema.optional(),
    elementKind: ElementKindSchema.optional(),
    /** Только WORKFLOW/ROUTINE: папка, предвыбранная в мастере. */
    folderId: IdSchema.optional(),
    /** Только WORKFLOW/ROUTINE. */
    executionMode: ExecutionModeSchema.optional(),
    /** Только NODE/ELEMENT: переключатели диалога («реактивный триггер», «сохранять тип входа»). */
    toggles: z.record(z.string(), z.boolean()).optional(),
  })
  .superRefine((draft, ctx) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    const isNode = draft.goal === 'NODE' || draft.goal === 'ELEMENT';
    if (isNode) {
      if (draft.nodeKind === undefined && draft.elementKind === undefined) {
        issue(`${draft.goal} требует nodeKind`, ['nodeKind']);
      }
      if (draft.folderId !== undefined) issue('folderId допустим только у WORKFLOW', ['folderId']);
      if (draft.executionMode !== undefined) {
        issue('executionMode допустим только у WORKFLOW', ['executionMode']);
      }
    } else {
      if (draft.nodeKind !== undefined || draft.elementKind !== undefined)
        issue('nodeKind допустим только у NODE', ['nodeKind']);
      if (draft.toggles !== undefined) issue('toggles допустимы только у NODE', ['toggles']);
    }
  });
export type DraftPrompt = z.infer<typeof DraftPromptSchema>;

// ── V3-11b: вложения-документы композера ───────────────────────────

/** Лимиты вложений: inline-текст (как `json` item, ≤ 256 КБ), без путей `file://`. */
export const CHAT_ATTACHMENT_MAX_FILES = 5;
export const CHAT_ATTACHMENT_MAX_TOTAL_BYTES = 256 * 1024;

/**
 * Текстовый документ, приложенный к реплике (md, txt, json, csv, код…). Содержимое — данные:
 * в промпт попадает только через `wrapExternalData()`. Бинарные файлы — через `artifactId` (V3-20).
 */
export const ChatAttachmentSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  mimeType: z.string().min(1).max(200),
  sizeBytes: z.int().nonnegative(),
  text: z.string(),
});
export type ChatAttachment = z.infer<typeof ChatAttachmentSchema>;

export const ChatAttachmentListSchema = z
  .array(ChatAttachmentSchema)
  .max(CHAT_ATTACHMENT_MAX_FILES)
  .refine(
    (list) =>
      list.reduce((sum, a) => sum + utf8ByteLength(a.text), 0) <= CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
    { message: `вложения больше ${CHAT_ATTACHMENT_MAX_TOTAL_BYTES / 1024} КБ суммарно` },
  );

// ── V3 (spec §3.7, §16.3): scope пульта, карточки ленты, плашки субагентов ──

/**
 * Контекст треда V3. Временное имя: `ChatScopeType` пока V2-форма (`ROUTINE`/`ELEMENT`) —
 * её пишет сервер и enum БД (переименование значений — миграция 🔒 V3-05).
 */
// `ChatScopeTypeV3Schema` определён в `console.ts` (общий с контекстом пульта, V3-11a).

const SCOPE_V2_TO_V3: Record<ChatScopeType, ChatScopeTypeV3> = {
  PROJECT: 'PROJECT',
  ROUTINE: 'WORKFLOW',
  ELEMENT: 'NODE',
};

export function chatScopeTypeToV3(scope: ChatScopeType): ChatScopeTypeV3 {
  return SCOPE_V2_TO_V3[scope];
}

/** Обратный мост (enum БД уже V3 с 🔒 V3-05, API — V2 до V3-07). */
export function chatScopeTypeFromV3(scope: ChatScopeTypeV3): ChatScopeType {
  const found = (Object.keys(SCOPE_V2_TO_V3) as ChatScopeType[]).find(
    (k) => SCOPE_V2_TO_V3[k] === scope,
  );
  return found ?? 'PROJECT';
}

/**
 * Структурированный план-промпт режима `/work`: модель в чате формирует список конкретных задач
 * и самодостаточный промпт, по которому пользователь в 1 клик запускает исполнение в новом worktree.
 */
export const WorkExecutionPromptSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  tasks: z.array(z.string().trim().min(1).max(500)).min(1).max(25),
  prompt: z.string().trim().min(1).max(20_000),
});
export type WorkExecutionPrompt = z.infer<typeof WorkExecutionPromptSchema>;

/** Карточка ленты пульта (§16.3): ссылки на сущности, данные подгружает UI. */
export const ChatCardSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('workflow'), workflowId: IdSchema }),
  z.strictObject({ type: z.literal('run'), workflowRunId: IdSchema }),
  z.strictObject({ type: z.literal('alert'), alertId: IdSchema }),
  z.strictObject({ type: z.literal('input_request'), requestId: IdSchema }),
  z.strictObject({ type: z.literal('agent_instruction'), instructionId: IdSchema }),
  /** Режим `/work`: готовый список задач + промпт на исполнение в новом git worktree. */
  z.strictObject({
    type: z.literal('work_prompt'),
    title: z.string().trim().min(1).max(200),
    tasks: z.array(z.string().trim().min(1).max(500)).min(1).max(25),
    prompt: z.string().trim().min(1).max(20_000),
  }),
  /** Режим `/work`: изменения этого ответа закоммичены в ветку worktree треда. */
  z.strictObject({
    type: z.literal('work_change'),
    jobId: IdSchema,
    branch: z.string().min(1).max(200),
    filesChanged: z.int().nonnegative(),
    additions: z.int().nonnegative(),
    deletions: z.int().nonnegative(),
  }),
  /** V3-11a: ассистент предлагает экран пульта-«телефона» (форма настроек, подключение узла). */
  z.strictObject({ type: z.literal('screen'), screen: ConsoleScreenSchema }),
  z.strictObject({
    type: z.literal('memory_hits'),
    hits: z.array(
      z.strictObject({
        pointId: z.string().min(1),
        title: z.string().min(1).max(300),
        /** Обратные ссылки Tier 3 → Tier 2 (сырые записи архива). */
        rawEntryIds: z.array(IdSchema).min(1),
      }),
    ),
  }),
]);
export type ChatCard = z.infer<typeof ChatCardSchema>;

/** Плашка вызова инструмента/субагента (`chat.tool_call`, 3-уровневое делегирование, V3-19). */
export const ChatToolCallSchema = z.strictObject({
  tool: z.string().min(1).max(128),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  status: z.enum(['ok', 'error', 'escalated']),
  durationMs: z.int().nonnegative(),
  costUsd: z.number().nonnegative().nullable().optional(),
  modelId: z.string().min(1).max(200).optional(),
});
export type ChatToolCall = z.infer<typeof ChatToolCallSchema>;

const ChatTitleSchema = z.string().trim().min(1).max(200);

export const ChatThreadSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  title: ChatTitleSchema,
  target: ChatTargetSchema,
  /** Фокус контекста: рутина и/или папка. */
  routineId: IdSchema.optional(),
  folderId: IdSchema.optional(),
  /** V2 (U02): контекст треда; по умолчанию `PROJECT`. */
  scopeType: ChatScopeTypeSchema.optional(),
  scopeId: z.string().min(1).max(200).optional(),
  /** V2 (U05): сжатая память для Sliding Window. */
  rollingSummary: z.string().optional(),
  /** V3: область изоляции треда (`default` | `workflow:<id>`). */
  namespace: z.string().min(1).max(200).optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  /** Архивный тред: не показывается в списке по умолчанию. */
  archivedAt: IsoDateTimeSchema.optional(),
  /** Режим доступа (`read` по умолчанию; `work` — после команды `/work`). */
  accessMode: ChatAccessModeSchema.optional(),
  /** Открытая WORK-сессия треда: агентская задача `CHAT_WORK` с веткой-worktree. */
  workJobId: IdSchema.optional(),
});
export type ChatThread = z.infer<typeof ChatThreadSchema>;

/**
 * WORK-сессия треда: ветка `feat/chat-*` в git worktree, куда CLI-агент коммитит правки.
 * Живёт до публикации в `main` (ветка вливается и удаляется) или отмены; следующая правка
 * открывает новую ветку.
 */
export const ChatWorkSessionSchema = z.strictObject({
  threadId: IdSchema,
  jobId: IdSchema,
  branch: z.string().min(1).max(200),
  status: AgentJobStatusSchema,
  filesChanged: z.int().nonnegative(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  previewStatus: PreviewLifecycleStatusSchema,
  previewUrl: z.string().min(1).nullable(),
  previewError: z.string().nullable(),
});
export type ChatWorkSession = z.infer<typeof ChatWorkSessionSchema>;

/** `GET /chat/threads/:id/work` и событие `chat.work.updated`: `session = null` — ветки нет. */
export const ChatWorkStateSchema = z.strictObject({
  threadId: IdSchema,
  session: ChatWorkSessionSchema.nullable(),
});
export type ChatWorkState = z.infer<typeof ChatWorkStateSchema>;

export const ChatMessageSchema = z
  .strictObject({
    id: IdSchema,
    tenantId: TenantIdSchema,
    threadId: IdSchema,
    role: ChatRoleSchema,
    /** markdown */
    content: z.string(),
    draftPrompt: DraftPromptSchema.optional(),
    /** V3-11b: документы, приложенные к реплике пользователя (только `user`). */
    attachments: ChatAttachmentListSchema.optional(),
    /** Вызов модели, породивший ответ (`TokenUsage`). */
    tokenUsageId: IdSchema.optional(),
    /** V2 (U02/U05): статус outbox ответа; у старых сообщений — `COMPLETED`. */
    status: OutboxStatusSchema.optional(),
    /** V2: модель, которой отвечено это сообщение (смена модели посреди треда). */
    modelUsed: z.string().min(1).max(200).optional(),
    inputTokens: z.int().nonnegative().optional(),
    outputTokens: z.int().nonnegative().optional(),
    /** V3: карточки ленты пульта. */
    cards: z.array(ChatCardSchema).optional(),
    /** V3: плашки субагентов/инструментов этого ответа. */
    toolCalls: z.array(ChatToolCallSchema).optional(),
    /** V3: черновик графа сценария, собранный пультом (Read-Only — применяется через agent_instructions). */
    draftWorkflow: WorkflowGraphSchema.optional(),
    createdAt: IsoDateTimeSchema,
  })
  .superRefine((message, ctx) => {
    if (message.role !== 'user' && message.attachments !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'attachments есть только у реплик user',
        path: ['attachments'],
      });
    }
    if (message.role === 'assistant') return;
    for (const field of ['draftPrompt', 'tokenUsageId', 'toolCalls', 'draftWorkflow'] as const) {
      if (message[field] !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `${field} есть только у ответов assistant`,
          path: [field],
        });
      }
    }
  });
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

// ── REST (§8.2) ─────────────────────────────────────────────────────

export const CreateChatThreadRequestSchema = z.strictObject({
  /** Не задан — сервер подставит по первому сообщению. */
  title: ChatTitleSchema.optional(),
  target: ChatTargetSchema,
  routineId: IdSchema.optional(),
  folderId: IdSchema.optional(),
});
export type CreateChatThreadRequest = z.infer<typeof CreateChatThreadRequestSchema>;

/** Переименование треда и смена модели посреди диалога. */
export const UpdateChatThreadRequestSchema = z
  .strictObject({
    title: ChatTitleSchema.optional(),
    target: ChatTargetSchema.optional(),
    /** true — в архив, false — вернуть из архива. */
    archived: z.boolean().optional(),
    /** Режим доступа: `work` — только CLI-модель с правом `/work` (Настройки → CLI-агенты). */
    accessMode: ChatAccessModeSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'нужно хотя бы одно поле',
  });
export type UpdateChatThreadRequest = z.infer<typeof UpdateChatThreadRequestSchema>;

/** Желаемая длина ответа ассистента чата (подсказка модели, не жёсткий лимит токенов). */
export const ChatReplyLengthSchema = z.enum(['short', 'normal', 'long']);
export type ChatReplyLength = z.infer<typeof ChatReplyLengthSchema>;

export const PostChatMessageRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(20_000),
  /** voice — текст получен через `POST /stt`. */
  inputMode: InputModeSchema.default('text'),
  /** Длина ответа; не задана — `normal` (без отдельной подсказки). */
  replyLength: ChatReplyLengthSchema.optional(),
  /**
   * V3-11a: где пользователь сейчас в системе (навигация → контекст). Только подсказка
   * Read-Only ассистенту; права и тред от неё не меняются.
   */
  context: ConsoleContextSchema.optional(),
  /** V3-11b: документы из композера (текст, ≤ 5 файлов, ≤ 256 КБ суммарно). */
  attachments: ChatAttachmentListSchema.optional(),
});
export type PostChatMessageRequest = z.infer<typeof PostChatMessageRequestSchema>;

/**
 * V3-18, DB-First: `reply` — реплика ассистента в статусе `QUEUED` с пустым текстом; текст
 * печатается дельтами `chat.stream.delta` (только RAM), итог (`COMPLETED | FAILED`) приходит одним
 * `chat.message`. `/команда` отвечает сразу (`COMPLETED`).
 */
export const PostChatMessageResponseSchema = z.strictObject({
  /** Нет у команд `/work` и `/read`: смена режима в ленту не пишется, её показывает индикатор. */
  message: ChatMessageSchema.optional(),
  reply: ChatMessageSchema.optional(),
  /** Обновлённый тред — после команд `/work` и `/read` (смена режима доступа). */
  thread: ChatThreadSchema.optional(),
});
export type PostChatMessageResponse = z.infer<typeof PostChatMessageResponseSchema>;
