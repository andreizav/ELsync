import {
  ChatTargetSchema,
  DraftPromptSchema,
  WorktreeDiffSchema,
  type ChatMessage,
  type ChatThread,
} from '@elsync/shared';

export function toChatThreadDto(row: {
  id: string;
  tenantId: string;
  title: string;
  mode: 'CHAT_ONLY' | 'FILE_WRITE';
  target: unknown;
  routineId: string | null;
  folderId: string | null;
  worktreeJobId: string | null;
  /** V2 (U02): необязательны — запросы с узким `select` их не выбирают. */
  scopeType?: 'PROJECT' | 'ROUTINE' | 'ELEMENT';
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
    ...(row.routineId !== null && { routineId: row.routineId }),
    ...(row.folderId !== null && { folderId: row.folderId }),
    ...(row.worktreeJobId !== null && { worktreeJobId: row.worktreeJobId }),
    ...(row.scopeType !== undefined && { scopeType: row.scopeType }),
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
  draftPrompt: unknown;
  fileDiff: unknown;
  tokenUsageId: string | null;
  /** V2 (U02): outbox и учёт модели на сообщение. */
  status?: 'QUEUED' | 'COMPLETED' | 'FAILED';
  modelUsed?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  createdAt: Date;
}): ChatMessage {
  return {
    id: row.id,
    tenantId: row.tenantId,
    threadId: row.threadId,
    role: row.role,
    content: row.content,
    ...(row.draftPrompt !== null && {
      draftPrompt: DraftPromptSchema.parse(row.draftPrompt),
    }),
    ...(row.fileDiff !== null && {
      fileDiff: WorktreeDiffSchema.parse(row.fileDiff),
    }),
    ...(row.tokenUsageId !== null && { tokenUsageId: row.tokenUsageId }),
    ...(row.status !== undefined && { status: row.status }),
    ...(row.modelUsed != null && { modelUsed: row.modelUsed }),
    ...(row.inputTokens != null && { inputTokens: row.inputTokens }),
    ...(row.outputTokens != null && { outputTokens: row.outputTokens }),
    createdAt: row.createdAt.toISOString(),
  };
}
