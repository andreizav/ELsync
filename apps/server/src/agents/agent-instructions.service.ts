import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  CLI_LOCAL_PROVIDER_TYPES,
  AGENT_LOG_TAIL_MAX_BYTES,
  ChatScopeTypeV3Schema,
  IdSchema,
  canRoleUseChatWork,
  type AgentInstructionLogResponse,
  type AgentInstructionView,
  type ChatCard,
  type ChatScopeTypeV3,
  type CreateAgentInstructionRequestV3,
  type CreateAgentJobRequest,
  type Role,
} from '@elsync/shared';
import type { AuditActor } from '../audit/audit.service.js';
import { AuditService } from '../audit/audit.service.js';
import { toChatMessageDto } from '../chat/chat-mapper.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { SecretScrubber } from '../security/secret-scrubber.js';
import { AgentJobsQueueService, type AgentJobLifecycleHooks } from './agent-jobs-queue.service.js';
import { AgentJobsService } from './agent-jobs.service.js';
import { AgentLogService } from './agent-log.service.js';
import {
  AGENT_INSTRUCTION_JOB_SELECT,
  toAgentInstructionView,
} from './agent-instruction-mapper.js';
import { CliAgentsService } from './cli-agents.service.js';
import { SubagentRouterService } from './subagent-router.service.js';

export interface ListAgentInstructionsFilter {
  scopeType?: ChatScopeTypeV3;
  scopeId?: string;
  workflowId?: string;
  chatSessionId?: string;
  limit?: number;
}

/**
 * V3-19: контур `agent_instructions` (spec §3.7, §12, §16.3–16.4).
 *
 * Строгий инвариант DB-First («ровно 2 записи на инструкцию»):
 * 1) `INSERT (QUEUED)` до постановки в BullMQ (`agent-jobs`);
 * 2) один финальный `UPDATE (DEMO_READY | FAILED)` по завершении CLI-оркестратора в worktree.
 * Промежуточный `RUNNING` и итоговый `PUBLISHED` выводятся на лету из связанной `AgentJob`,
 * а обновления в UI доставляются через Socket.IO (`agent.instruction.updated`) в RAM.
 */
/** «claude_cli · qwen2.5-coder» — кому ушла инструкция (V3-11c: тот, кто выбран в пульте). */
function orchestratorLabel(body: CreateAgentInstructionRequestV3): string {
  return body.modelId ? `${body.targetOrchestrator} · ${body.modelId}` : body.targetOrchestrator;
}

@Injectable()
export class AgentInstructionsService implements OnModuleInit, AgentJobLifecycleHooks {
  private readonly logger = new Logger(AgentInstructionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentJobs: AgentJobsService,
    private readonly queue: AgentJobsQueueService,
    private readonly agentLogs: AgentLogService,
    private readonly cliAgents: CliAgentsService,
    private readonly subagentRouter: SubagentRouterService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  onModuleInit(): void {
    this.queue.registerLifecycleHooks(this);
  }

  async list(
    tenantId: string,
    filter: ListAgentInstructionsFilter = {},
  ): Promise<AgentInstructionView[]> {
    const take = Math.min(100, Math.max(1, filter.limit ?? 30));
    const rows = await this.prisma.agentInstruction.findMany({
      where: {
        tenantId,
        ...(filter.scopeType !== undefined && { scopeType: filter.scopeType }),
        ...(filter.scopeId !== undefined && { scopeId: filter.scopeId }),
        ...(filter.workflowId !== undefined && { workflowId: filter.workflowId }),
        ...(filter.chatSessionId !== undefined && { chatSessionId: filter.chatSessionId }),
      },
      include: {
        agentJob: {
          select: AGENT_INSTRUCTION_JOB_SELECT,
        },
      },
      orderBy: { createdAt: 'desc' },
      take,
    });

    return rows.map((row) =>
      toAgentInstructionView(row, row.agentJob, this.subagentRouter.peekJobRuns(row.agentJobId)),
    );
  }

  async getById(tenantId: string, id: string): Promise<AgentInstructionView> {
    const row = await this.prisma.agentInstruction.findFirst({
      where: { id, tenantId },
      include: {
        agentJob: {
          select: AGENT_INSTRUCTION_JOB_SELECT,
        },
      },
    });
    if (!row) {
      throw new ElsyncError(
        'AGENT_INSTRUCTION_NOT_FOUND',
        'Инструкция агенту не найдена',
        { id },
        { status: 404 },
      );
    }
    return toAgentInstructionView(
      row,
      row.agentJob,
      this.subagentRouter.peekJobRuns(row.agentJobId),
    );
  }

  async getLog(
    tenantId: string,
    id: string,
    tailBytes = AGENT_LOG_TAIL_MAX_BYTES,
  ): Promise<AgentInstructionLogResponse> {
    const row = await this.prisma.agentInstruction.findFirst({
      where: { id, tenantId },
      select: { id: true, logFileUri: true },
    });
    if (!row) {
      throw new ElsyncError(
        'AGENT_INSTRUCTION_NOT_FOUND',
        'Инструкция агенту не найдена',
        { id },
        { status: 404 },
      );
    }
    const clamped = Math.min(AGENT_LOG_TAIL_MAX_BYTES, Math.max(256, tailBytes));
    const tail = await this.agentLogs.tail(row.logFileUri, clamped);
    return {
      instructionId: row.id,
      available: tail.available,
      text: tail.text,
      truncated: tail.truncated,
      sizeBytes: tail.sizeBytes,
    };
  }

  async create(
    tenantId: string,
    body: CreateAgentInstructionRequestV3,
    actor: AuditActor,
    role: Role = 'OWNER',
  ): Promise<AgentInstructionView> {
    if (!canRoleUseChatWork(role)) {
      throw new ElsyncError(
        'CHAT_WORK_ROLE_FORBIDDEN',
        'Вашей роли не разрешено запускать изменения в репозитории',
        { role },
        { status: 403 },
      );
    }

    let isWorkMode = body.workMode === true;
    if (body.chatSessionId) {
      const thread = await this.prisma.chatThread.findFirst({
        where: { id: body.chatSessionId, tenantId },
        select: { id: true, mode: true },
      });
      if (!thread) {
        throw new ElsyncError(
          'CHAT_THREAD_NOT_FOUND',
          'Тред чата не найден',
          { chatSessionId: body.chatSessionId },
          { status: 404 },
        );
      }
      if (thread.mode === 'FILE_WRITE') isWorkMode = true;
    }

    if (
      isWorkMode &&
      !(await this.cliAgents.isChatWorkAllowed(tenantId, body.targetOrchestrator, body.modelId))
    ) {
      throw new ElsyncError(
        'CHAT_WORK_NOT_ALLOWED',
        'Этой модели разрешено только чтение: права меняются в Настройки → CLI-агенты',
        { agent: body.targetOrchestrator, modelId: body.modelId ?? null },
        { status: 403 },
      );
    }

    const resolved = await this.resolveJobPromptAndNamespace(tenantId, body, isWorkMode);

    if (body.localProviderId !== undefined) {
      // V3-11c: Claude CLI на локальной модели — только включённый LM Studio / Ollama тенанта.
      const provider = await this.prisma.aiProvider.findFirst({
        where: { id: body.localProviderId, tenantId },
        select: { type: true, enabled: true, baseUrl: true },
      });
      const localTypes: readonly string[] = CLI_LOCAL_PROVIDER_TYPES;
      if (
        !provider ||
        !provider.enabled ||
        !provider.baseUrl ||
        !localTypes.includes(provider.type)
      ) {
        throw new ElsyncError(
          'LOCAL_PROVIDER_INVALID',
          'Локальный провайдер не найден, выключен или не LM Studio / Ollama',
          { localProviderId: body.localProviderId },
          { status: 400 },
        );
      }
    }

    // 1) Создаём worktree + AgentJob без постановки в очередь, чтобы записать INSERT инструкции ДО старта воркера.
    const createdJob = await this.agentJobs.createJob(tenantId, resolved.jobRequest, actor, {
      deferEnqueue: true,
    });

    const wtRow = createdJob.worktreeId
      ? await this.prisma.worktree.findFirst({
          where: { id: createdJob.worktreeId, tenantId },
          select: { branch: true, path: true },
        })
      : null;

    const logFileUri = this.agentLogs.uriFor(createdJob.id);

    // 2) Запись №1 в `agent_instructions`: INSERT (QUEUED) + при наличии чата карточка `agent_instruction`.
    const { instruction, cardMessage } = await this.prisma.$transaction(async (tx) => {
      const created = await tx.agentInstruction.create({
        data: {
          tenantId,
          namespace: resolved.namespace,
          scopeType: ChatScopeTypeV3Schema.parse(body.scopeType),
          scopeId: body.scopeId ?? null,
          workflowId: resolved.workflowId ?? null,
          chatSessionId: body.chatSessionId ?? null,
          sourceMessageId: body.sourceMessageId ?? null,
          promptText: body.promptText,
          targetOrchestrator: body.targetOrchestrator,
          status: 'QUEUED',
          agentJobId: createdJob.id,
          gitBranch: wtRow?.branch ?? null,
          worktreePath: wtRow?.path ?? null,
          logFileUri,
        },
      });

      let chatMsg = null;
      if (body.chatSessionId) {
        const cards: ChatCard[] = [{ type: 'agent_instruction', instructionId: created.id }];
        chatMsg = await tx.chatMessage.create({
          data: {
            tenantId,
            threadId: body.chatSessionId,
            role: 'assistant',
            status: 'COMPLETED',
            content: `Инструкция передана CLI-оркестратору (${orchestratorLabel(body)}) в изолированный worktree.`,
            modelUsed: orchestratorLabel(body).slice(0, 200),
            cards: cards as unknown as Prisma.InputJsonValue,
          },
        });
        await tx.chatThread.update({
          where: { id: body.chatSessionId },
          data: { updatedAt: new Date() },
        });
      }

      await this.audit.record(
        {
          tenantId,
          actor: { ...actor, agentJobId: createdJob.id },
          action: 'agent_instruction.create',
          target: `agent_instruction:${created.id}`,
          details: {
            scopeType: body.scopeType,
            ...(body.scopeId !== undefined && { scopeId: body.scopeId }),
            targetOrchestrator: body.targetOrchestrator,
            ...(body.modelId !== undefined && { modelId: body.modelId }),
            ...(body.localProviderId !== undefined && { localProviderId: body.localProviderId }),
            agentJobId: createdJob.id,
          },
        },
        tx,
      );

      return { instruction: created, cardMessage: chatMsg };
    });

    if (cardMessage && body.chatSessionId) {
      this.realtime.publish(tenantId, 'chat.message', toChatMessageDto(cardMessage), {
        chatId: body.chatSessionId,
      });
    }

    const initialView = toAgentInstructionView(instruction, {
      id: createdJob.id,
      status: createdJob.status,
      error: null,
      worktree: wtRow ? { branch: wtRow.branch } : null,
    });
    this.realtime.publish(tenantId, 'agent.instruction.updated', initialView);

    // 3) Ставим задачу в очередь `agent-jobs`; если очередь недоступна — единственный финальный UPDATE (FAILED).
    try {
      await this.agentJobs.enqueuePreparedJob(
        tenantId,
        createdJob.id,
        resolved.jobRequest.text,
        resolved.nodeKey,
      );
    } catch (error) {
      const errMsg = SecretScrubber.scrubString(describeError(error));
      const failed = await this.prisma.agentInstruction.update({
        where: { id: instruction.id, status: 'QUEUED' },
        data: {
          status: 'FAILED',
          resultSummary: errMsg,
          finishedAt: new Date(),
        },
      });
      this.realtime.publish(
        tenantId,
        'agent.instruction.updated',
        toAgentInstructionView(failed, { id: createdJob.id, status: 'FAILED', error: errMsg }),
      );
      throw error;
    }

    return initialView;
  }

  /** Хук очереди: возвращает `instruction.id` для задачи (атрибуция `token_usage.agentInstructionId`). */
  async findInstructionIdForJob(tenantId: string, jobId: string): Promise<string | null> {
    const row = await this.prisma.agentInstruction.findFirst({
      where: { tenantId, agentJobId: jobId },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /** Хук очереди: живой прогресс (`RUNNING` и др.) — только в RAM по Socket.IO, 0 записей в БД. */
  async onJobProgress(tenantId: string, jobId: string): Promise<void> {
    const row = await this.prisma.agentInstruction.findFirst({
      where: { tenantId, agentJobId: jobId },
      include: {
        agentJob: {
          select: AGENT_INSTRUCTION_JOB_SELECT,
        },
      },
    });
    if (!row) return;
    const view = toAgentInstructionView(row, row.agentJob, this.subagentRouter.peekJobRuns(jobId));
    this.realtime.publish(tenantId, 'agent.instruction.updated', view);
  }

  /**
   * Хук очереди: завершение CLI-задачи — ровно один финальный `UPDATE` в `agent_instructions`
   * (`DEMO_READY` или `FAILED`), сохранение `subagentRunsJson` и `previewUrl`.
   * Возвращает `true`, если у задачи есть связанная инструкция.
   */
  async onJobFinished(
    tenantId: string,
    jobId: string,
    outcome: {
      ok: boolean;
      previewUrl?: string | undefined;
      summary?: string | null;
      errorMessage?: string | null;
    },
  ): Promise<boolean> {
    const row = await this.prisma.agentInstruction.findFirst({
      where: { tenantId, agentJobId: jobId },
      select: { id: true, status: true },
    });
    if (!row) {
      this.subagentRouter.drainJobRuns(jobId);
      return false;
    }

    const subagentRuns = this.subagentRouter.drainJobRuns(jobId);
    const cleanSummary = outcome.ok
      ? outcome.summary
        ? SecretScrubber.scrubString(outcome.summary)
        : null
      : outcome.errorMessage
        ? SecretScrubber.scrubString(outcome.errorMessage)
        : 'CLI-оркестратор завершился с ошибкой';

    // Запись №2 в `agent_instructions`: единственный финальный UPDATE с guard `status: 'QUEUED'`.
    if (row.status === 'QUEUED') {
      await this.prisma.agentInstruction
        .update({
          where: { id: row.id, status: 'QUEUED' },
          data: {
            status: outcome.ok ? 'DEMO_READY' : 'FAILED',
            previewUrl: outcome.previewUrl ?? null,
            ...(subagentRuns.length > 0 && {
              subagentRunsJson: subagentRuns as unknown as Prisma.InputJsonValue,
            }),
            resultSummary: cleanSummary,
            finishedAt: new Date(),
          },
        })
        .catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
            return null;
          }
          this.logger.warn(
            `Не удалось завершить agent_instruction ${row.id}: ${describeError(error)}`,
          );
          return null;
        });
    }

    const fresh = await this.prisma.agentInstruction.findFirst({
      where: { id: row.id, tenantId },
      include: {
        agentJob: {
          select: AGENT_INSTRUCTION_JOB_SELECT,
        },
      },
    });
    if (fresh) {
      this.realtime.publish(
        tenantId,
        'agent.instruction.updated',
        toAgentInstructionView(fresh, fresh.agentJob),
      );
    }

    return true;
  }

  private async resolveJobPromptAndNamespace(
    tenantId: string,
    body: CreateAgentInstructionRequestV3,
    isWorkMode = false,
  ): Promise<{
    jobRequest: CreateAgentJobRequest;
    namespace: string;
    workflowId: string | null;
    nodeKey: string | null;
  }> {
    const model = {
      agent: body.targetOrchestrator,
      ...(body.modelId !== undefined && { modelId: body.modelId }),
      ...(body.localProviderId !== undefined && { localProviderId: body.localProviderId }),
    };

    if (body.scopeType === 'WORKFLOW') {
      const wfId = body.scopeId ?? '';
      if (!IdSchema.safeParse(wfId).success) {
        throw new ElsyncError(
          'WORKFLOW_NOT_FOUND',
          'Сценарий не найден',
          { workflowId: wfId },
          { status: 404 },
        );
      }
      const wf = await this.prisma.workflow.findFirst({
        where: { id: wfId, tenantId },
        select: { id: true },
      });
      if (!wf) {
        throw new ElsyncError(
          'WORKFLOW_NOT_FOUND',
          'Сценарий не найден',
          { workflowId: wfId },
          { status: 404 },
        );
      }
      const namespace = body.namespace !== 'default' ? body.namespace : `workflow:${wf.id}`;
      return {
        namespace,
        workflowId: wf.id,
        nodeKey: null,
        jobRequest: {
          kind: 'EDIT_WORKFLOW',
          text: body.promptText,
          inputMode: 'text',
          workflowId: wf.id,
          routineId: wf.id,
          model,
        },
      };
    }

    if (body.scopeType === 'NODE') {
      const wfId = body.workflowId ?? '';
      const wf = await this.prisma.workflow.findFirst({
        where: { id: wfId, tenantId },
        select: { id: true },
      });
      if (!wf) {
        throw new ElsyncError(
          'WORKFLOW_NOT_FOUND',
          'Сценарий узла не найден',
          { workflowId: wfId },
          { status: 404 },
        );
      }
      const namespace = body.namespace !== 'default' ? body.namespace : `workflow:${wf.id}`;
      const rawNodeId = body.scopeId ?? '';
      const isUuidNode = IdSchema.safeParse(rawNodeId).success;

      if (isUuidNode) {
        return {
          namespace,
          workflowId: wf.id,
          nodeKey: rawNodeId,
          jobRequest: {
            kind: 'EDIT_NODE',
            text: body.promptText,
            inputMode: 'text',
            workflowId: wf.id,
            routineId: wf.id,
            nodeId: rawNodeId,
            model,
          },
        };
      }

      return {
        namespace,
        workflowId: wf.id,
        nodeKey: null,
        jobRequest: {
          kind: 'EDIT_WORKFLOW',
          text: `[Узел ${rawNodeId}] ${body.promptText}`.slice(0, 20_000),
          inputMode: 'text',
          workflowId: wf.id,
          routineId: wf.id,
          model,
        },
      };
    }

    // PROJECT: из чата в режиме `/work` — `CHAT_WORK` (полный allowlist + превью), иначе `CHAT_FILE_WRITE` (docs/skills), вне чата — `ADD_SETTING`.
    if (body.chatSessionId) {
      return {
        namespace: body.namespace,
        workflowId: null,
        nodeKey: null,
        jobRequest: {
          kind: isWorkMode ? 'CHAT_WORK' : 'CHAT_FILE_WRITE',
          text: body.promptText,
          inputMode: 'text',
          chatThreadId: body.chatSessionId,
          model,
        },
      };
    }

    return {
      namespace: body.namespace,
      workflowId: null,
      nodeKey: null,
      jobRequest: {
        kind: 'ADD_SETTING',
        text: body.promptText,
        inputMode: 'text',
        model,
      },
    };
  }
}
