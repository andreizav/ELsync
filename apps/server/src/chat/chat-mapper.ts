import {
  ChatAttachmentListSchema,
  ChatCardSchema,
  ChatTargetSchema,
  DraftPromptSchema,
  chatScopeTypeFromV3,
  type ChatScopeTypeV3,
  type ChatMessage,
  type ChatThread,
} from '@elsync/shared';

export function toChatThreadDto(row: {
  id: string;
  tenantId: string;
  title: string;
  target: unknown;
  workflowId: string | null;
  folderId: string | null;
  /** V2 (U02): необязательны — запросы с узким `select` их не выбирают. */
  scopeType?: ChatScopeTypeV3;
  scopeId?: string | null;
  rollingSummary?: string | null;
  archivedAt?: Date | null;
  /** `chat_threads.mode`: `FILE_WRITE` = режим `/work`, иначе `read`. */
  mode?: 'CHAT_ONLY' | 'FILE_WRITE';
  /** Открытая WORK-сессия (задача `CHAT_WORK`). */
  worktreeJobId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}): ChatThread {
  return {
    id: row.id,
    tenantId: row.tenantId,
    title: row.title,
    target: ChatTargetSchema.parse(row.target),
    ...(row.workflowId !== null && { routineId: row.workflowId }),
    ...(row.folderId !== null && { folderId: row.folderId }),
    ...(row.scopeType !== undefined && { scopeType: chatScopeTypeFromV3(row.scopeType) }),
    ...(row.scopeId != null && { scopeId: row.scopeId }),
    ...(row.rollingSummary != null && { rollingSummary: row.rollingSummary }),
    ...(row.archivedAt != null && { archivedAt: row.archivedAt.toISOString() }),
    ...(row.mode !== undefined && { accessMode: row.mode === 'FILE_WRITE' ? 'work' : 'read' }),
    ...(row.worktreeJobId != null && { workJobId: row.worktreeJobId }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toChatMessageDto(row: {
  id: string;
  tenantId: string;
  threadId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  draftWorkflow: unknown;
  /** V3-11b: документы реплики пользователя (узкие `select` их не выбирают). */
  attachments?: unknown;
  tokenUsageId: string | null;
  /** V2 (U02): outbox и учёт модели на сообщение. */
  status?: 'QUEUED' | 'COMPLETED' | 'FAILED';
  modelUsed?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** V3: карточки ленты (V3-15 — `{ type: 'run' }` у ответа на `/команду`). */
  cards?: unknown;
  createdAt: Date;
}): ChatMessage {
  return {
    id: row.id,
    tenantId: row.tenantId,
    threadId: row.threadId,
    role: row.role,
    content: row.content,
    ...(row.draftWorkflow !== null && {
      draftPrompt: DraftPromptSchema.parse(row.draftWorkflow),
    }),
    ...(row.attachments != null && {
      attachments: ChatAttachmentListSchema.parse(row.attachments),
    }),
    ...(row.tokenUsageId !== null && { tokenUsageId: row.tokenUsageId }),
    ...(row.status !== undefined && { status: row.status }),
    ...(row.modelUsed != null && { modelUsed: row.modelUsed }),
    ...(row.inputTokens != null && { inputTokens: row.inputTokens }),
    ...(row.outputTokens != null && { outputTokens: row.outputTokens }),
    ...(row.cards != null && { cards: ChatCardSchema.array().parse(row.cards) }),
    createdAt: row.createdAt.toISOString(),
  };
}
