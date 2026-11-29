import { z } from 'zod';
import { CliAgentKindSchema, InputModeSchema, WorktreeDiffSchema } from './agent.js';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema } from './common.js';
import { ElementKindSchema } from './element.js';
import { ExecutionModeSchema } from './routine.js';

/**
 * Чат проекта (§3.7). `CHAT_ONLY` — строго read-only: обсуждение, контекст проекта, черновики
 * промптов. `FILE_WRITE` — создание файлов (скиллы, README, docs, отчёты) через worktree и
 * задачу `CHAT_FILE_WRITE` с диффом в чате и подтверждением публикации.
 */
export const ChatModeSchema = z.enum(['CHAT_ONLY', 'FILE_WRITE']);
export type ChatMode = z.infer<typeof ChatModeSchema>;

export const ChatRoleSchema = z.enum(['user', 'assistant', 'system']);

/** V2 (U02): контекст треда — весь проект, рутина (`scopeId` = routineId) или элемент (elementKey). */
export const ChatScopeTypeSchema = z.enum(['PROJECT', 'ROUTINE', 'ELEMENT']);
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
export const DraftPromptGoalSchema = z.enum(['ROUTINE', 'ELEMENT']);
export type DraftPromptGoal = z.infer<typeof DraftPromptGoalSchema>;

/**
 * Структурированный черновик готового промпта. Поля переносятся в `AgentPrompt` как есть:
 * «Протестировать в создании рутины» → мастер «+ Создать рутину» (`CREATE_ROUTINE`),
 * «Создать элемент по промпту» → «+ Добавить элемент» (`CREATE_ELEMENT`).
 */
export const DraftPromptSchema = z
  .strictObject({
    goal: DraftPromptGoalSchema,
    title: z.string().min(1).max(200),
    /** Лимит как у `AgentPrompt.text`. */
    text: z.string().min(1).max(20_000),
    /** Только ELEMENT (обязательно). */
    elementKind: ElementKindSchema.optional(),
    /** Только ROUTINE: папка, предвыбранная в мастере. */
    folderId: IdSchema.optional(),
    /** Только ROUTINE. */
    executionMode: ExecutionModeSchema.optional(),
    /** Только ELEMENT: переключатели диалога («реактивный триггер», «сохранять тип входа»). */
    toggles: z.record(z.string(), z.boolean()).optional(),
  })
  .superRefine((draft, ctx) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    if (draft.goal === 'ELEMENT') {
      if (draft.elementKind === undefined) issue('ELEMENT требует elementKind', ['elementKind']);
      if (draft.folderId !== undefined) issue('folderId допустим только у ROUTINE', ['folderId']);
      if (draft.executionMode !== undefined) {
        issue('executionMode допустим только у ROUTINE', ['executionMode']);
      }
    } else {
      if (draft.elementKind !== undefined)
        issue('elementKind допустим только у ELEMENT', ['elementKind']);
      if (draft.toggles !== undefined) issue('toggles допустимы только у ELEMENT', ['toggles']);
    }
  });
export type DraftPrompt = z.infer<typeof DraftPromptSchema>;

/** FILE_WRITE пишет файлы через CLI-агента в worktree (§10.2), поэтому цель — только `cli`. */
function refineModeTarget(
  value: { mode?: ChatMode | undefined; target?: ChatTarget | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.mode === 'FILE_WRITE' && value.target !== undefined && value.target.type !== 'cli') {
    ctx.addIssue({
      code: 'custom',
      message: 'режим FILE_WRITE работает только через CLI-агента',
      path: ['target'],
    });
  }
}

const ChatTitleSchema = z.string().trim().min(1).max(200);

export const ChatThreadSchema = z
  .strictObject({
    id: IdSchema,
    tenantId: TenantIdSchema,
    title: ChatTitleSchema,
    mode: ChatModeSchema,
    target: ChatTargetSchema,
    /** Фокус контекста: рутина и/или папка. */
    routineId: IdSchema.optional(),
    folderId: IdSchema.optional(),
    /** FILE_WRITE: задача `CHAT_FILE_WRITE` (worktree, дифф, публикация). */
    worktreeJobId: IdSchema.optional(),
    /** V2 (U02): контекст треда; по умолчанию `PROJECT`. */
    scopeType: ChatScopeTypeSchema.optional(),
    scopeId: z.string().min(1).max(200).optional(),
    /** V2 (U05): сжатая память для Sliding Window. */
    rollingSummary: z.string().optional(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .superRefine(refineModeTarget);
export type ChatThread = z.infer<typeof ChatThreadSchema>;

export const ChatMessageSchema = z
  .strictObject({
    id: IdSchema,
    tenantId: TenantIdSchema,
    threadId: IdSchema,
    role: ChatRoleSchema,
    /** markdown */
    content: z.string(),
    draftPrompt: DraftPromptSchema.optional(),
    /** FILE_WRITE: изменения ветки worktree для подтверждения публикации. */
    fileDiff: WorktreeDiffSchema.optional(),
    /** Вызов модели, породивший ответ (`TokenUsage`). */
    tokenUsageId: IdSchema.optional(),
    /** V2 (U02/U05): статус outbox ответа; у старых сообщений — `COMPLETED`. */
    status: OutboxStatusSchema.optional(),
    /** V2: модель, которой отвечено это сообщение (смена модели посреди треда). */
    modelUsed: z.string().min(1).max(200).optional(),
    inputTokens: z.int().nonnegative().optional(),
    outputTokens: z.int().nonnegative().optional(),
    createdAt: IsoDateTimeSchema,
  })
  .superRefine((message, ctx) => {
    if (message.role === 'assistant') return;
    for (const field of ['draftPrompt', 'fileDiff', 'tokenUsageId'] as const) {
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

// ── REST (§8.2: бэкенд CHAT_ONLY — T08a, FILE_WRITE — T08b) ─────────

export const CreateChatThreadRequestSchema = z
  .strictObject({
    /** Не задан — сервер подставит по первому сообщению. */
    title: ChatTitleSchema.optional(),
    mode: ChatModeSchema.default('CHAT_ONLY'),
    target: ChatTargetSchema,
    routineId: IdSchema.optional(),
    folderId: IdSchema.optional(),
  })
  .superRefine(refineModeTarget);
export type CreateChatThreadRequest = z.infer<typeof CreateChatThreadRequestSchema>;

/** Переключение режима и модели. Сочетание mode+target сервер проверяет по итоговому треду. */
export const UpdateChatThreadRequestSchema = z
  .strictObject({
    title: ChatTitleSchema.optional(),
    mode: ChatModeSchema.optional(),
    target: ChatTargetSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'нужно хотя бы одно поле',
  })
  .superRefine(refineModeTarget);
export type UpdateChatThreadRequest = z.infer<typeof UpdateChatThreadRequestSchema>;

export const PostChatMessageRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(20_000),
  /** voice — текст получен через `POST /stt`. */
  inputMode: InputModeSchema.default('text'),
});
export type PostChatMessageRequest = z.infer<typeof PostChatMessageRequestSchema>;

/**
 * CHAT_ONLY отвечает синхронно (`reply`). FILE_WRITE ставит/продолжает задачу `CHAT_FILE_WRITE`
 * (`jobId`), ответ и `fileDiff` приходят событием `chat.message`.
 */
export const PostChatMessageResponseSchema = z.strictObject({
  message: ChatMessageSchema,
  reply: ChatMessageSchema.optional(),
  jobId: IdSchema.optional(),
});
export type PostChatMessageResponse = z.infer<typeof PostChatMessageResponseSchema>;
