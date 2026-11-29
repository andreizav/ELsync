import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';
import { ElementKindSchema } from './element.js';
import { SettingKeySchema } from './settings.js';

export const AgentJobKindSchema = z.enum([
  'CREATE_ROUTINE',
  'EDIT_ROUTINE',
  'EDIT_NODE',
  'CREATE_ELEMENT',
  'ADD_SETTING',
]);
export type AgentJobKind = z.infer<typeof AgentJobKindSchema>;

export const AgentJobStatusSchema = z.enum([
  'QUEUED',
  'PREPARING',
  'RUNNING',
  'WAITING_USER',
  'TESTING',
  'READY_FOR_REVIEW',
  'PUBLISHING',
  'PUBLISHED',
  'FAILED',
  'DISCARDED',
]);
export type AgentJobStatus = z.infer<typeof AgentJobStatusSchema>;

export const InputModeSchema = z.enum(['text', 'voice']);
export const CliAgentKindSchema = z.enum(['claude_cli', 'gemini_cli']);

/** Запрос на агентскую задачу (`POST /agent-jobs`, §3.5). */
export const AgentPromptSchema = z
  .strictObject({
    kind: AgentJobKindSchema,
    text: z.string().min(1).max(20_000),
    inputMode: InputModeSchema,
    folderId: IdSchema.optional(),
    routineId: IdSchema.optional(),
    nodeId: IdSchema.optional(),
    elementKind: ElementKindSchema.optional(),
    /** `modelId` не задан — модель CLI по умолчанию, `--model` не передаётся (§11.2). */
    model: z.strictObject({ agent: CliAgentKindSchema, modelId: z.string().min(1).optional() }),
    toggles: z.record(z.string(), z.boolean()).optional(),
  })
  .superRefine((prompt, ctx) => {
    const require = (field: 'folderId' | 'routineId' | 'nodeId' | 'elementKind'): void => {
      if (prompt[field] === undefined) {
        ctx.addIssue({ code: 'custom', message: `${prompt.kind} требует ${field}`, path: [field] });
      }
    };
    switch (prompt.kind) {
      case 'CREATE_ROUTINE':
        require('folderId');
        break;
      case 'EDIT_ROUTINE':
        require('routineId');
        break;
      case 'EDIT_NODE':
        require('routineId');
        require('nodeId');
        break;
      case 'CREATE_ELEMENT':
        require('elementKind');
        break;
      case 'ADD_SETTING':
        break;
    }
  });
export type AgentPrompt = z.infer<typeof AgentPromptSchema>;

export const UserInputKindSchema = z.enum([
  'TEXT',
  'SECRET',
  'QR',
  'CONFIRM',
  'CHOICE',
  'FOLDER_PICK',
  'OAUTH_CONNECT',
  'INSTRUCTIONS',
]);
export type UserInputKind = z.infer<typeof UserInputKindSchema>;

export const UserInputStatusSchema = z.enum(['PENDING', 'ANSWERED', 'CANCELLED', 'EXPIRED']);

/** Интерактивная карточка запроса агента к пользователю. */
export const UserInputRequestSchema = z
  .strictObject({
    id: IdSchema,
    jobId: IdSchema,
    kind: UserInputKindSchema,
    title: z.string().min(1).max(200),
    /** markdown */
    body: z.string(),
    options: z
      .array(z.strictObject({ id: z.string().min(1), label: z.string().min(1) }))
      .optional(),
    settingKey: SettingKeySchema.optional(),
    qrPayload: z.string().min(1).optional(),
    status: UserInputStatusSchema,
    expiresAt: IsoDateTimeSchema.optional(),
  })
  .superRefine((request, ctx) => {
    if (request.kind === 'CHOICE' && (request.options?.length ?? 0) === 0) {
      ctx.addIssue({ code: 'custom', message: 'CHOICE требует options', path: ['options'] });
    }
    if (request.kind === 'QR' && request.qrPayload === undefined) {
      ctx.addIssue({ code: 'custom', message: 'QR требует qrPayload', path: ['qrPayload'] });
    }
  });
export type UserInputRequest = z.infer<typeof UserInputRequestSchema>;

/**
 * Ответ на карточку. Значение секрета уходит отдельным эндпоинтом и в ответ агенту не попадает —
 * здесь только `secretId`.
 */
export const UserInputAnswerSchema = z.strictObject({
  requestId: IdSchema,
  text: z.string().optional(),
  choiceIds: z.array(z.string().min(1)).optional(),
  confirmed: z.boolean().optional(),
  secretId: IdSchema.optional(),
  folder: z
    .strictObject({
      provider: z.enum(['local', 'gdrive']),
      id: z.string().min(1),
      path: z.string().optional(),
    })
    .optional(),
});
export type UserInputAnswer = z.infer<typeof UserInputAnswerSchema>;

/** Сообщение ленты агентской задачи (`agent.message`). `nodeId` — чат конкретного элемента. */
export const AgentMessageSchema = z.strictObject({
  id: IdSchema,
  jobId: IdSchema,
  nodeId: IdSchema.optional(),
  role: z.enum(['user', 'agent', 'system', 'tool']),
  kind: z.enum(['text', 'progress', 'diff', 'gate_result']),
  content: z.unknown(),
  createdAt: IsoDateTimeSchema,
});
export type AgentMessage = z.infer<typeof AgentMessageSchema>;

// ── Гейты и публикация (§10.6) ──────────────────────────────────────

export const GateCheckResultSchema = z.strictObject({
  ok: z.boolean(),
  durationMs: z.int().nonnegative(),
  /** Хвост вывода команды при провале (без секретов). */
  message: z.string().optional(),
});
export type GateCheckResult = z.infer<typeof GateCheckResultSchema>;

export const AgentGatesResultSchema = z.strictObject({
  jobId: IdSchema,
  build: GateCheckResultSchema,
  typecheck: GateCheckResultSchema,
  test: GateCheckResultSchema,
  allowlist: z.strictObject({ ok: z.boolean(), violations: z.array(z.string()) }),
  durationMs: z.int().nonnegative(),
});
export type AgentGatesResult = z.infer<typeof AgentGatesResultSchema>;

export const PublishStageSchema = z.enum([
  'gates',
  'merge',
  'skill',
  'index',
  'restart',
  'cleanup',
  'done',
]);
export type PublishStage = z.infer<typeof PublishStageSchema>;
