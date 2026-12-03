import {
  ChatCardSchema,
  ChatTargetSchema,
  DraftPromptSchema,
  WorktreeDiffSchema,
  chatScopeTypeFromV3,
  type ChatScopeTypeV3,
  type ChatMessage,
  type ChatThread,
} from '@elsync/shared';

export function toChatThreadDto(row: {
  id: string;
  tenantId: string;
  title: string;
  mode: 'CHAT_ONLY' | 'FILE_WRITE';
  target: unknown;
  workflowId: string | null;
  folderId: string | null;
  worktreeJobId: string | null;
  /** V2 (U02): необязательны — запросы с узким `select` их не выбирают. */
  scopeType?: ChatScopeTypeV3;
  scopeId?: string | null;
  rollingSummary?: string | null;
  createdAt: Date;
  updatedAt: Date;
}): ChatThread {
  return {
    id: row.id,
    tenantId: row.tenantId,
    title: row.title,
    mode: row.mode,
    target: ChatTargetSchema.parse(row.target),
    ...(row.workflowId !== null && { routineId: row.workflowId }),
    ...(row.folderId !== null && { folderId: row.folderId }),
    ...(row.worktreeJobId !== null && { worktreeJobId: row.worktreeJobId }),
    ...(row.scopeType !== undefined && { scopeType: chatScopeTypeFromV3(row.scopeType) }),
    ...(row.scopeId != null && { scopeId: row.scopeId }),
    ...(row.rollingSummary != null && { rollingSummary: row.rollingSummary }),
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
  fileDiff: unknown;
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
    ...(row.fileDiff !== null && {
      fileDiff: WorktreeDiffSchema.parse(row.fileDiff),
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
