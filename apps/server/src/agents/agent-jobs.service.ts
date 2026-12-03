import { Injectable } from '@nestjs/common';
import {
  AgentPromptSchema,
  agentJobKindToV3,
  type AgentJobKind,
  type AgentJobView,
  type AgentMessage,
  type CreateAgentJobRequest,
  type PostAgentMessageRequest,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import { WorktreeService } from '../worktrees/worktree.service.js';
import { AgentJobsQueueService } from './agent-jobs-queue.service.js';
import { CliAgentsService } from './cli-agents.service.js';

function deriveRoutineName(promptText: string): string {
  const firstLine = promptText.trim().split(/\r?\n/)[0]?.trim() ?? '';
  if (!firstLine) return 'Новая рутина';
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
}

/**
 * Создание и продолжение агентских задач (`POST /agent-jobs`, `POST /agent-jobs/:id/messages`, §8.2, T08b).
 */
@Injectable()
export class AgentJobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worktrees: WorktreeService,
    private readonly routines: WorkflowsService,
    private readonly cliAgents: CliAgentsService,
    private readonly queue: AgentJobsQueueService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  async createJob(
    tenantId: string,
    body: CreateAgentJobRequest,
    actor: AuditActor,
    options?: { deferEnqueue?: boolean },
  ): Promise<AgentJobView> {
    if (body.folderId) {
      const folder = await this.prisma.folder.findFirst({
        where: { id: body.folderId, tenantId },
        select: { id: true },
      });
      if (!folder) {
        throw new ElsyncError(
          'FOLDER_NOT_FOUND',
          'Папка не найдена',
          { folderId: body.folderId },
          { status: 404 },
        );
      }
    }

    if (body.routineId) {
      const routine = await this.prisma.workflow.findFirst({
        where: { id: body.routineId, tenantId },
        select: { id: true },
      });
      if (!routine) {
        throw new ElsyncError(
          'ROUTINE_NOT_FOUND',
          'Рутина не найдена',
          { routineId: body.routineId },
          { status: 404 },
        );
      }
    }

    if (body.chatThreadId) {
      const thread = await this.prisma.chatThread.findFirst({
        where: { id: body.chatThreadId, tenantId },
        select: { id: true },
      });
      if (!thread) {
        throw new ElsyncError(
          'CHAT_THREAD_NOT_FOUND',
          'Тред чата не найден',
          { chatThreadId: body.chatThreadId },
          { status: 404 },
        );
      }
    }

    const cliAgent = await this.cliAgents.resolveForJob(tenantId, body.model.agent);
    const createdJob = await this.worktrees.createWorktreeForJob(tenantId, body, {
      cliAgentId: cliAgent.id,
      initialStatus: 'QUEUED',
      initialWorktreeStatus: 'ACTIVE',
      actor,
    });

    let workflowId = body.workflowId ?? body.routineId;
    let effectivePrompt = body;
    const v3Kind = agentJobKindToV3(body.kind);

    if (v3Kind === 'CREATE_WORKFLOW' && !workflowId && body.folderId) {
      const draftDetail = await this.routines.create(
        tenantId,
        {
          folderId: body.folderId,
          name: deriveRoutineName(body.text),
          executionMode: 'auto',
          concurrency: 1,
          priority: 0,
        },
        { ...actor, agentJobId: createdJob.id },
      );
      workflowId = draftDetail.routine.id;
      effectivePrompt = { ...body, workflowId, routineId: workflowId };
    }

    const nodeKey = v3Kind === 'EDIT_NODE' ? (body.nodeId ?? null) : null;

    const updatedJob = await this.prisma.$transaction(async (tx) => {
      if (workflowId) {
        await tx.workflow.update({
          where: { id: workflowId },
          data: { worktreeJobId: createdJob.id },
        });
        if (createdJob.worktreeId) {
          await tx.worktree.update({
            where: { id: createdJob.worktreeId },
            data: { workflowId },
          });
        }
      }

      if (body.chatThreadId) {
        await tx.chatThread.update({
          where: { id: body.chatThreadId },
          data: { worktreeJobId: createdJob.id },
        });
      }

      const jobRow = await tx.agentJob.update({
        where: { id: createdJob.id },
        data: {
          prompt: effectivePrompt as unknown as Prisma.InputJsonValue,
          ...(nodeKey !== null && { nodeKey }),
        },
      });

      const msgRow = await tx.agentMessage.create({
        data: {
          tenantId,
          jobId: createdJob.id,
          nodeKey,
          role: 'user',
          kind: 'text',
          content: { text: body.text, inputMode: body.inputMode } as Prisma.InputJsonValue,
        },
      });

      return { jobRow, msgRow };
    });

    const msgDto: AgentMessage = {
      id: updatedJob.msgRow.id,
      jobId: updatedJob.msgRow.jobId,
      ...(updatedJob.msgRow.nodeKey !== null && { nodeId: updatedJob.msgRow.nodeKey }),
      role: 'user',
      kind: 'text',
      content: updatedJob.msgRow.content,
      createdAt: updatedJob.msgRow.createdAt.toISOString(),
    };
    this.realtime.publish(tenantId, 'agent.message', msgDto, { jobId: createdJob.id });
    this.realtime.publish(
      tenantId,
      'agent.job.status',
      { jobId: createdJob.id, status: 'QUEUED' },
      { jobId: createdJob.id, ...(workflowId && { workflowId }) },
    );

    if (!options?.deferEnqueue) {
      await this.enqueuePreparedJob(tenantId, createdJob.id, body.text, nodeKey);
    }

    return {
      id: updatedJob.jobRow.id,
      tenantId: updatedJob.jobRow.tenantId,
      worktreeId: updatedJob.jobRow.worktreeId,
      kind: updatedJob.jobRow.kind as AgentJobKind,
      status: updatedJob.jobRow.status,
      prompt: AgentPromptSchema.parse(updatedJob.jobRow.prompt),
      cliAgentId: updatedJob.jobRow.cliAgentId,
      cliSessionId: updatedJob.jobRow.cliSessionId,
      nodeKey: updatedJob.jobRow.nodeKey,
      summary: updatedJob.jobRow.summary,
      error: updatedJob.jobRow.error ?? null,
      createdAt: updatedJob.jobRow.createdAt.toISOString(),
      startedAt: updatedJob.jobRow.startedAt?.toISOString() ?? null,
      finishedAt: updatedJob.jobRow.finishedAt?.toISOString() ?? null,
    };
  }

  /** Ставит уже подготовленную задачу в BullMQ; при сбое очереди помечает задачу `FAILED`. */
  async enqueuePreparedJob(
    tenantId: string,
    jobId: string,
    promptText: string,
    nodeKey: string | null,
  ): Promise<void> {
    try {
      await this.queue.enqueue({
        jobId,
        tenantId,
        mode: 'initial',
        promptText,
        ...(nodeKey !== null && { nodeId: nodeKey }),
      });
    } catch (error) {
      await this.prisma.agentJob.update({
        where: { id: jobId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          error: {
            code: error instanceof ElsyncError ? error.code : 'QUEUE_ENQUEUE_FAILED',
            message: error instanceof Error ? error.message : String(error),
          } as Prisma.InputJsonValue,
        },
      });
      throw error;
    }
  }

  async postMessage(
    tenantId: string,
    jobId: string,
    body: PostAgentMessageRequest,
    actor: AuditActor,
  ): Promise<AgentMessage> {
    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId },
      include: { worktree: { select: { workflowId: true } } },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }

    if (job.status === 'PUBLISHED' || job.status === 'DISCARDED') {
      throw new ElsyncError(
        'AGENT_JOB_CLOSED',
        `Задача ${jobId} уже закрыта (${job.status})`,
        { jobId, status: job.status },
        { status: 409 },
      );
    }

    if (
      this.queue.isJobActive(jobId) ||
      job.status === 'QUEUED' ||
      job.status === 'PREPARING' ||
      job.status === 'RUNNING' ||
      job.status === 'TESTING' ||
      job.status === 'PUBLISHING'
    ) {
      throw new ElsyncError(
        'AGENT_JOB_BUSY',
        'Задача сейчас выполняется; дождитесь завершения текущего шага',
        { jobId, status: job.status },
        { status: 409 },
      );
    }

    const prompt = AgentPromptSchema.parse(job.prompt);
    const routineId = prompt.workflowId ?? prompt.routineId ?? job.worktree?.workflowId;
    const nodeKey = body.nodeId ?? null;

    const msgRow = await this.prisma.$transaction(async (tx) => {
      if (job.status === 'WAITING_USER') {
        await tx.userInputRequest.updateMany({
          where: { tenantId, jobId, status: 'PENDING' },
          data: { status: 'CANCELLED' },
        });
      }

      const createdMsg = await tx.agentMessage.create({
        data: {
          tenantId,
          jobId,
          nodeKey,
          role: 'user',
          kind: 'text',
          content: { text: body.text, inputMode: body.inputMode } as Prisma.InputJsonValue,
        },
      });

      await tx.agentJob.update({
        where: { id: jobId },
        data: {
          status: 'QUEUED',
          finishedAt: null,
          error: Prisma.DbNull,
          ...(body.nodeId !== undefined && { nodeKey: body.nodeId }),
        },
      });

      await this.audit.record(
        {
          tenantId,
          actor: { ...actor, agentJobId: jobId },
          action: 'agent_job.message',
          target: `agent_job:${jobId}`,
          details: {
            inputMode: body.inputMode,
            ...(body.nodeId !== undefined && { nodeId: body.nodeId }),
            hasSession: job.cliSessionId !== null,
          },
        },
        tx,
      );

      return createdMsg;
    });

    const dto: AgentMessage = {
      id: msgRow.id,
      jobId: msgRow.jobId,
      ...(msgRow.nodeKey !== null && { nodeId: msgRow.nodeKey }),
      role: 'user',
      kind: 'text',
      content: msgRow.content,
      createdAt: msgRow.createdAt.toISOString(),
    };
    this.realtime.publish(tenantId, 'agent.message', dto, { jobId });
    this.realtime.publish(
      tenantId,
      'agent.job.status',
      { jobId, status: 'QUEUED' },
      { jobId, ...(routineId && { workflowId: routineId }) },
    );

    await this.queue.enqueue({
      jobId,
      tenantId,
      mode: 'resume',
      promptText: body.text,
      ...(body.nodeId !== undefined && { nodeId: body.nodeId }),
    });

    return dto;
  }
}
