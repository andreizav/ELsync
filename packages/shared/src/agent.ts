import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema } from './common.js';
import { ElementKindSchema } from './element.js';
import { NodeKindSchema } from './node.js';
import { SecretInputSchema, SecretMetaSchema, SettingKeySchema } from './settings.js';

/** @deprecated V2 — используйте `AgentJobKindV3Schema` (V3, снимается в V3-28). */
export const AgentJobKindSchema = z.enum([
  'CREATE_ROUTINE',
  'EDIT_ROUTINE',
  'EDIT_NODE',
  'CREATE_ELEMENT',
  'ADD_SETTING',
  /** Режим «Создание файлов» Чата проекта (§3.7): скиллы, README, docs, отчёты — через worktree. */
  'CHAT_FILE_WRITE',
  /** Режим `/work` чата: CLI-агент правит весь репозиторий в своей ветке-worktree `feat/chat-*`. */
  'CHAT_WORK',
]);
/** @deprecated V2 — используйте `AgentJobKindV3` (V3, снимается в V3-28). */
export type AgentJobKind = z.infer<typeof AgentJobKindSchema>;

/**
 * Вид worktree (≡ Prisma `WorktreeKind`); ветка `feat/<kind>-<slug>`.
 * @deprecated V2 — используйте `WorktreeKindV3Schema` (V3, снимается в V3-28).
 */
export const WorktreeKindSchema = z.enum(['ROUTINE', 'ELEMENT', 'SETTING', 'CHAT']);
/** @deprecated V2 — используйте `WorktreeKindV3` (V3, снимается в V3-28). */
export type WorktreeKind = z.infer<typeof WorktreeKindSchema>;

/** Path-allowlist V3 (spec §12): узлы в `nodes/**`, скиллы сценариев в `.claude/skills/workflows/**`. */
export const AGENT_V3_PATH_ALLOWLIST = [
  'apps/server/src/nodes/**',
  'apps/web/src/app/nodes/**',
  'packages/shared/src/nodes/**',
  'config/settings/definitions/**',
  'apps/web/src/assets/i18n/**',
  '.claude/skills/workflows/**',
] as const;

/**
 * @deprecated V2-алиас; с V3-08 совпадает с `AGENT_V3_PATH_ALLOWLIST`.
 */
export const AGENT_BASE_PATH_ALLOWLIST = AGENT_V3_PATH_ALLOWLIST;

/** CHAT_FILE_WRITE пишет только документацию и скиллы, код — никогда. */
export const CHAT_FILE_WRITE_PATH_ALLOWLIST = [
  '.claude/skills/**',
  'docs/**',
  'README.md',
  'reports/**',
] as const;

/**
 * CHAT_WORK (режим `/work`): весь репозиторий. Запрещённые пути (миграции, `.env*`, `docker/**`,
 * `scripts/**`) и секреты по-прежнему блокируют публикацию гейтами.
 */
export const CHAT_WORK_PATH_ALLOWLIST = ['**'] as const;

/**
 * Режим доступа треда чата: `read` (по умолчанию) — строго чтение; `work` — CLI-агент правит
 * репозиторий в собственной ветке-worktree (`feat/chat-*`), main меняется только публикацией.
 * Хранится в колонке `chat_threads.mode` (`CHAT_ONLY` = `read`, `FILE_WRITE` = `work`).
 */
export const ChatAccessModeSchema = z.enum(['read', 'work']);
export type ChatAccessMode = z.infer<typeof ChatAccessModeSchema>;

// ── V3 (spec §3.6, §12) ──────────────────────────────────────────────

/**
 * Виды агентских задач V3. Временное имя: `AgentJobKind` — V2-форма (enum БД, сервер);
 * значения переименовываются миграцией 🔒 V3-05 и кодом V3-08.
 */
export const AgentJobKindV3Schema = z.enum([
  'CREATE_WORKFLOW',
  'EDIT_WORKFLOW',
  'EDIT_NODE',
  'CREATE_NODE',
  'ADD_SETTING',
  'CHAT_FILE_WRITE',
  'CHAT_WORK',
]);
export type AgentJobKindV3 = z.infer<typeof AgentJobKindV3Schema>;

/** Вид worktree V3; ветка `feat/<kind>-<slug>` (`workflow`, `node`, `setting`, `chat`). */
export const WorktreeKindV3Schema = z.enum(['WORKFLOW', 'NODE', 'SETTING', 'CHAT']);
export type WorktreeKindV3 = z.infer<typeof WorktreeKindV3Schema>;

const JOB_KIND_V2_TO_V3: Record<AgentJobKind, AgentJobKindV3> = {
  CREATE_ROUTINE: 'CREATE_WORKFLOW',
  EDIT_ROUTINE: 'EDIT_WORKFLOW',
  EDIT_NODE: 'EDIT_NODE',
  CREATE_ELEMENT: 'CREATE_NODE',
  ADD_SETTING: 'ADD_SETTING',
  CHAT_FILE_WRITE: 'CHAT_FILE_WRITE',
  CHAT_WORK: 'CHAT_WORK',
};
const WORKTREE_KIND_V2_TO_V3: Record<WorktreeKind, WorktreeKindV3> = {
  ROUTINE: 'WORKFLOW',
  ELEMENT: 'NODE',
  SETTING: 'SETTING',
  CHAT: 'CHAT',
};

export function agentJobKindToV3(kind: AgentJobKind | AgentJobKindV3): AgentJobKindV3 {
  if (
    kind === 'CREATE_WORKFLOW' ||
    kind === 'EDIT_WORKFLOW' ||
    kind === 'EDIT_NODE' ||
    kind === 'CREATE_NODE' ||
    kind === 'ADD_SETTING' ||
    kind === 'CHAT_FILE_WRITE' ||
    kind === 'CHAT_WORK'
  ) {
    return kind;
  }
  return JOB_KIND_V2_TO_V3[kind];
}

export function worktreeKindToV3(kind: WorktreeKind): WorktreeKindV3 {
  return WORKTREE_KIND_V2_TO_V3[kind];
}

/** Обратный мост (enum БД уже V3 с 🔒 V3-05, API — V2 до V3-08). */
export function worktreeKindFromV3(kind: WorktreeKindV3): WorktreeKind {
  const found = (Object.keys(WORKTREE_KIND_V2_TO_V3) as WorktreeKind[]).find(
    (k) => WORKTREE_KIND_V2_TO_V3[k] === kind,
  );
  return found ?? 'CHAT';
}

/** Имя ветки агента V3: `feat/workflow-<slug>`, `feat/node-<key>`, `feat/setting-<key>`, `feat/chat-<slug>`. */
export function agentBranchName(kind: WorktreeKindV3, slug: string): string {
  const safe = slug
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `feat/${kind.toLowerCase()}-${safe}`;
}

/**
 * Что задача может менять без отдельного CONFIRM (V3-08: `AGENT_V3_PATH_ALLOWLIST`);
 * `CHAT_FILE_WRITE` — только документация и скиллы.
 */
export function agentPathAllowlist(kind: AgentJobKind | AgentJobKindV3): readonly string[] {
  if (kind === 'CHAT_FILE_WRITE') return CHAT_FILE_WRITE_PATH_ALLOWLIST;
  if (kind === 'CHAT_WORK') return CHAT_WORK_PATH_ALLOWLIST;
  return AGENT_V3_PATH_ALLOWLIST;
}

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

/** Запрос на агентскую задачу (`POST /agent-jobs`, §3.5 / spec §12). */
export const AgentPromptSchema = z
  .strictObject({
    kind: z.union([AgentJobKindV3Schema, AgentJobKindSchema]),
    text: z.string().min(1).max(20_000),
    inputMode: InputModeSchema,
    folderId: IdSchema.optional(),
    workflowId: IdSchema.optional(),
    routineId: IdSchema.optional(),
    nodeId: IdSchema.optional(),
    nodeKind: NodeKindSchema.optional(),
    elementKind: ElementKindSchema.optional(),
    /** `modelId` не задан — модель CLI по умолчанию, `--model` не передаётся (§11.2). */
    model: z.strictObject({
      agent: CliAgentKindSchema,
      modelId: z.string().min(1).optional(),
      /** V3-11c: Claude CLI на модели `modelId` этого локального провайдера (LM Studio / Ollama). */
      localProviderId: IdSchema.optional(),
    }),
    toggles: z.record(z.string(), z.boolean()).optional(),
    /** Только CHAT_FILE_WRITE / CHAT_WORK: тред Чата проекта, из которого создана задача. */
    chatThreadId: IdSchema.optional(),
  })
  .superRefine((prompt, ctx) => {
    const require = (
      field: 'folderId' | 'workflowId' | 'nodeId' | 'nodeKind' | 'chatThreadId',
    ): void => {
      if (prompt[field] === undefined) {
        ctx.addIssue({ code: 'custom', message: `${prompt.kind} требует ${field}`, path: [field] });
      }
    };
    switch (agentJobKindToV3(prompt.kind)) {
      case 'CREATE_WORKFLOW':
        require('folderId');
        break;
      case 'EDIT_WORKFLOW':
        if (prompt.workflowId === undefined && prompt.routineId === undefined) {
          require('workflowId');
        }
        break;
      case 'EDIT_NODE':
        if (prompt.workflowId === undefined && prompt.routineId === undefined) {
          require('workflowId');
        }
        require('nodeId');
        break;
      case 'CREATE_NODE':
        if (prompt.nodeKind === undefined && prompt.elementKind === undefined) {
          require('nodeKind');
        }
        break;
      case 'ADD_SETTING':
        break;
      case 'CHAT_FILE_WRITE':
      case 'CHAT_WORK':
        require('chatThreadId');
        break;
    }
    if (
      prompt.kind !== 'CHAT_FILE_WRITE' &&
      prompt.kind !== 'CHAT_WORK' &&
      prompt.chatThreadId !== undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'chatThreadId допустим только у CHAT_FILE_WRITE и CHAT_WORK',
        path: ['chatThreadId'],
      });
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

/** Детали карточки CONFIRM для подтверждения изменений вне path-allowlist (§10.6). */
export const UserInputAllowlistDetailsSchema = z.strictObject({
  pathsKey: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1),
});
export type UserInputAllowlistDetails = z.infer<typeof UserInputAllowlistDetailsSchema>;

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
    details: UserInputAllowlistDetailsSchema.optional(),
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

export const UserInputRequestsQuerySchema = z.strictObject({
  status: UserInputStatusSchema.optional(),
  jobId: IdSchema.optional(),
});
export type UserInputRequestsQuery = z.infer<typeof UserInputRequestsQuerySchema>;

export const AnswerUserInputSecretRequestSchema = z.strictObject({
  value: SecretInputSchema,
});
export type AnswerUserInputSecretRequest = z.infer<typeof AnswerUserInputSecretRequestSchema>;

export const AnswerUserInputSecretResponseSchema = z.strictObject({
  secretId: IdSchema,
  last4: z.string().length(4).nullable(),
});
export type AnswerUserInputSecretResponse = z.infer<typeof AnswerUserInputSecretResponseSchema>;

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

/** Изменённый файл ветки worktree относительно `main`. */
export const DiffFileSchema = z.strictObject({
  path: z.string().min(1),
  status: z.enum(['added', 'modified', 'deleted', 'renamed']),
  /** Для renamed. */
  oldPath: z.string().min(1).optional(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  /** Вне path-allowlist задачи — публикация только после CONFIRM. */
  outsideAllowlist: z.boolean(),
});
export type DiffFile = z.infer<typeof DiffFileSchema>;

/**
 * Сводка изменений ветки (`GET /agent-jobs/:id/diff`, T08a) и `ChatMessage.fileDiff` (§3.7).
 * `patch` — unified diff, обрезанный до лимита (`truncated = true`), без файлов-секретов.
 */
export const WorktreeDiffSchema = z.strictObject({
  jobId: IdSchema,
  branch: z.string().min(1),
  baseCommit: z.string().regex(/^[0-9a-f]{7,64}$/),
  headCommit: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** На сколько коммитов ветка worktree отстаёт от `main` (§10.4, §18). */
  behindMainCount: z.int().nonnegative().optional(),
  files: z.array(DiffFileSchema),
  patch: z.string().optional(),
  truncated: z.boolean(),
});
export type WorktreeDiff = z.infer<typeof WorktreeDiffSchema>;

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

export const AgentJobViewSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  worktreeId: IdSchema.nullable(),
  kind: z.union([AgentJobKindV3Schema, AgentJobKindSchema]),
  status: AgentJobStatusSchema,
  prompt: AgentPromptSchema,
  cliAgentId: IdSchema,
  cliSessionId: z.string().nullable(),
  nodeKey: z.string().nullable(),
  summary: z.string().nullable(),
  error: z.unknown().nullable(),
  createdAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
});
export type AgentJobView = z.infer<typeof AgentJobViewSchema>;

/** Строка списка «Текущие задачи»: задача + ветка её worktree (если он ещё есть). */
export const AgentTaskItemSchema = AgentJobViewSchema.extend({
  branch: z.string().nullable(),
});
export type AgentTaskItem = z.infer<typeof AgentTaskItemSchema>;

export const PublishAgentJobResponseSchema = z.strictObject({
  jobId: IdSchema,
  status: z.literal('PUBLISHED'),
  mergeCommit: z.string().regex(/^[0-9a-f]{7,64}$/),
  skillPath: z.string().optional(),
});
export type PublishAgentJobResponse = z.infer<typeof PublishAgentJobResponseSchema>;

/**
 * Публикация — ветка worktree, влитая в `main` (`worktrees.status = MERGED`). Откат —
 * revert-коммит, собранный и проверенный гейтами во временном worktree, затем `merge --no-ff`.
 */
export const PublicationViewSchema = z.strictObject({
  /** id строки `worktrees`. */
  id: IdSchema,
  jobId: IdSchema.nullable(),
  kind: WorktreeKindV3Schema,
  jobKind: AgentJobKindV3Schema.nullable(),
  branch: z.string().min(1),
  /** Текст задачи (первые символы промпта) — человекочитаемое имя публикации. */
  title: z.string(),
  mergeCommit: z.string().regex(/^[0-9a-f]{7,64}$/),
  publishedAt: IsoDateTimeSchema,
  revertCommit: z
    .string()
    .regex(/^[0-9a-f]{7,64}$/)
    .nullable(),
  revertedAt: IsoDateTimeSchema.nullable(),
});
export type PublicationView = z.infer<typeof PublicationViewSchema>;

export const RevertPublicationResponseSchema = z.strictObject({
  publication: PublicationViewSchema,
  revertCommit: z.string().regex(/^[0-9a-f]{7,64}$/),
});
export type RevertPublicationResponse = z.infer<typeof RevertPublicationResponseSchema>;

export const RebaseAgentJobResponseSchema = z.strictObject({
  jobId: IdSchema,
  branch: z.string().min(1),
  baseCommit: z.string().regex(/^[0-9a-f]{7,64}$/),
  headCommit: z.string().regex(/^[0-9a-f]{7,64}$/),
  behindMainCount: z.int().nonnegative(),
  gates: AgentGatesResultSchema,
});
export type RebaseAgentJobResponse = z.infer<typeof RebaseAgentJobResponseSchema>;

// ── REST запросы задач, CLI-агенты и превью (T08b) ──────────────────

export const CreateAgentJobRequestSchema = AgentPromptSchema;
export type CreateAgentJobRequest = z.infer<typeof CreateAgentJobRequestSchema>;

export const PostAgentMessageRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(20_000),
  nodeId: IdSchema.optional(),
  inputMode: InputModeSchema.default('text'),
});
export type PostAgentMessageRequest = z.infer<typeof PostAgentMessageRequestSchema>;

/** Тип CLI-агента (≡ Prisma `CliAgentType`). */
export const CliAgentTypeSchema = z.enum(['CLAUDE_CLI', 'GEMINI_CLI']);
export type CliAgentType = z.infer<typeof CliAgentTypeSchema>;

/**
 * `local_provider` — Claude CLI ходит в локальный LM Studio / Ollama по Anthropic-совместимому
 * API (`ANTHROPIC_BASE_URL`) с моделью `localModelId` — оркестратор для агентских задач и чата.
 */
export const CliAuthModeSchema = z.enum(['api_key', 'subscription_login', 'local_provider']);
export type CliAuthMode = z.infer<typeof CliAuthModeSchema>;

/** Типы провайдеров, на которые можно направить Claude CLI (`authMode = local_provider`). */
export const CLI_LOCAL_PROVIDER_TYPES = ['LM_STUDIO', 'OLLAMA'] as const;

/**
 * Права моделей CLI-агента в чате: кому разрешён режим `/work`, а кому — только чтение.
 * `models` — правило по `modelId` (`''` — модель CLI по умолчанию); модель без правила берёт `default`.
 */
export const CliChatAccessSchema = z.strictObject({
  default: ChatAccessModeSchema,
  models: z.record(z.string().max(256), ChatAccessModeSchema),
});
export type CliChatAccess = z.infer<typeof CliChatAccessSchema>;

/** Права по умолчанию (колонка не заполнена): `/work` разрешён всем моделям CLI. */
export const DEFAULT_CLI_CHAT_ACCESS: CliChatAccess = { default: 'work', models: {} };

/** Разрешён ли режим `/work` модели `modelId` (не задана — модель CLI по умолчанию). */
export function isChatWorkAllowed(
  access: CliChatAccess | null | undefined,
  modelId: string | null | undefined,
): boolean {
  const policy = access ?? DEFAULT_CLI_CHAT_ACCESS;
  const rule = policy.models[modelId?.trim() ?? ''];
  return (rule ?? policy.default) === 'work';
}

export const CliAgentViewSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  type: CliAgentTypeSchema,
  binPath: z.string().min(1),
  version: z.string().nullable(),
  isDefault: z.boolean(),
  authMode: CliAuthModeSchema,
  secretId: IdSchema.nullable(),
  secret: SecretMetaSchema.nullable().optional(),
  localProviderId: IdSchema.nullable(),
  localModelId: z.string().nullable(),
  lastCheckAt: IsoDateTimeSchema.nullable(),
  lastCheckOk: z.boolean().nullable(),
  lastCheckOutput: z.string().nullable(),
  /** Права моделей этого CLI в чате (`/work` или только чтение); нет — `DEFAULT_CLI_CHAT_ACCESS`. */
  chatAccess: CliChatAccessSchema.optional(),
});
export type CliAgentView = z.infer<typeof CliAgentViewSchema>;

export const CliAgentCheckResultSchema = z.strictObject({
  ok: z.boolean(),
  checkedAt: IsoDateTimeSchema,
  version: z.string().nullable(),
  output: z.string().nullable(),
  agent: CliAgentViewSchema,
});
export type CliAgentCheckResult = z.infer<typeof CliAgentCheckResultSchema>;

export const PatchCliAgentRequestSchema = z
  .strictObject({
    isDefault: z.boolean().optional(),
    binPath: z.string().trim().min(1).max(1024).optional(),
    authMode: CliAuthModeSchema.optional(),
    secretId: IdSchema.nullable().optional(),
    localProviderId: IdSchema.nullable().optional(),
    localModelId: z.string().trim().min(1).max(256).nullable().optional(),
    chatAccess: CliChatAccessSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), {
    message: 'нужно хотя бы одно поле',
  });
export type PatchCliAgentRequest = z.infer<typeof PatchCliAgentRequestSchema>;

export const PreviewLifecycleStatusSchema = z.enum([
  'stopped',
  'building',
  'starting',
  'running',
  'failed',
]);
export type PreviewLifecycleStatus = z.infer<typeof PreviewLifecycleStatusSchema>;

export const PreviewStatusSchema = z.strictObject({
  jobId: IdSchema,
  status: PreviewLifecycleStatusSchema,
  port: z.int().min(1).max(65535).nullable(),
  url: z.string().min(1).nullable(),
  hasWebBuild: z.boolean(),
  lastHealthCheckAt: IsoDateTimeSchema.nullable(),
  error: z.string().nullable(),
});
export type PreviewStatus = z.infer<typeof PreviewStatusSchema>;
