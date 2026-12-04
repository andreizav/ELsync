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

export const AGENT_INSTRUCTION_JOB_SELECT = {
  id: true,
  status: true,
  summary: true,
  error: true,
  worktree: {
    select: {
      id: true,
      branch: true,
      previewUrl: true,
      mergeCommit: true,
      revertCommit: true,
    },
  },
} as const;

export type AgentInstructionJobSummary = Pick<AgentJob, 'id' | 'status' | 'error'> & {
  summary?: string | null;
  worktree?: {
    id?: string;
    branch: string;
    previewUrl?: string | null;
    mergeCommit?: string | null;
    revertCommit?: string | null;
  } | null;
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
  const mergeCommit = job?.worktree?.mergeCommit ?? null;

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
    previewUrl: job?.worktree?.previewUrl ?? row.previewUrl,
    subagentRuns,
    logFileUri: row.logFileUri,
    resultSummary: job?.summary ?? row.resultSummary,
    error: status === 'FAILED' ? (jobError ?? row.resultSummary) : null,
    publicationId: mergeCommit && job?.worktree?.id ? job.worktree.id : null,
    mergeCommit,
    revertCommit: job?.worktree?.revertCommit ?? null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
