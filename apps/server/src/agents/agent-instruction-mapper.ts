import {
  ChatScopeTypeV3Schema,
  SubagentRunSchema,
  type AgentInstructionStatus,
  type AgentInstructionView,
  type AgentJobStatus,
  type SubagentRun,
} from '@elsync/shared';
import { z } from 'zod';
import type { AgentInstruction, AgentJob } from '../generated/prisma/client.js';

export type AgentInstructionJobSummary = Pick<AgentJob, 'id' | 'status' | 'error'> & {
  worktree?: { branch: string } | null;
};

function deriveInstructionStatus(
  dbStatus: AgentInstructionStatus,
  jobStatus: AgentJobStatus | null,
): AgentInstructionStatus {
  if (jobStatus === 'PUBLISHED') return 'PUBLISHED';
  if (jobStatus === 'FAILED' || jobStatus === 'DISCARDED') return 'FAILED';
  if (jobStatus === 'READY_FOR_REVIEW') return 'DEMO_READY';
  if (
    jobStatus === 'PREPARING' ||
    jobStatus === 'RUNNING' ||
    jobStatus === 'TESTING' ||
    jobStatus === 'PUBLISHING' ||
    jobStatus === 'WAITING_USER'
  ) {
    return 'RUNNING';
  }
  return dbStatus;
}

function extractJobErrorMessage(error: unknown): string | null {
  if (!error) return null;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return null;
}

export function parseStoredSubagentRuns(raw: unknown): SubagentRun[] {
  const parsed = z.array(SubagentRunSchema).safeParse(raw);
  return parsed.success ? parsed.data : [];
}

/**
 * Собирает `AgentInstructionView` из строки БД + связанной `AgentJob` + живых плашек RAM.
 * Позволяет хранить в `agent_instructions` ровно 2 записи (`INSERT QUEUED` + 1 финальный `UPDATE`),
 * а промежуточный `RUNNING` и итоговый `PUBLISHED` выводить из `AgentJob`.
 */
export function toAgentInstructionView(
  row: AgentInstruction,
  job: AgentInstructionJobSummary | null,
  liveRuns: readonly SubagentRun[] = [],
): AgentInstructionView {
  const jobStatus = job?.status ?? null;
  const status = deriveInstructionStatus(row.status, jobStatus);
  const storedRuns = parseStoredSubagentRuns(row.subagentRunsJson);
  const subagentRuns = storedRuns.length > 0 ? storedRuns : [...liveRuns];
  const jobError = extractJobErrorMessage(job?.error);

  return {
    id: row.id,
    tenantId: row.tenantId,
    namespace: row.namespace,
    scopeType: ChatScopeTypeV3Schema.parse(row.scopeType),
    scopeId: row.scopeId,
    workflowId: row.workflowId,
    chatSessionId: row.chatSessionId,
    sourceMessageId: row.sourceMessageId,
    promptText: row.promptText,
    targetOrchestrator: row.targetOrchestrator,
    status,
    agentJobId: row.agentJobId,
    jobStatus,
    gitBranch: row.gitBranch ?? job?.worktree?.branch ?? null,
    previewUrl: row.previewUrl,
    subagentRuns,
    logFileUri: row.logFileUri,
    resultSummary: row.resultSummary,
    error: status === 'FAILED' ? (jobError ?? row.resultSummary) : null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
