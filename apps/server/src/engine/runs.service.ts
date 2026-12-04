import { randomUUID } from 'node:crypto';
import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import {
  OriginContextSchema,
  type ConfirmStepDecision,
  type CreateRunRequest,
  type ErrorBody,
  type OriginContext,
  type ExecutionSnapshotView,
  type RunStepView,
  type RunStepsQuery,
  type RunView,
  type RunsQuery,
  triggerTypeFromV3,
  workflowRunFromRunView,
  type WorkflowRun,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_SERVER_DEVICE_ID } from '../database/seed-database.js';
import { Prisma, type WorkflowRun as RunRow } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { GraphValidatorService } from '../workflows/graph-validator.service.js';
import { WorkflowDeletionService } from '../workflows/workflow-deletion.service.js';
import { routineDisabledError } from '../workflows/workflow-errors.js';
import { toExecutionSnapshotView } from './execution-snapshot-view.js';
import { RunExecutorService } from './run-executor.service.js';
import { RunsQueueService, computeRunPriority } from './runs-queue.service.js';

@Injectable()
export class RunsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: RunsQueueService,
    private readonly executor: RunExecutorService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly validator?: GraphValidatorService,
    @Optional() private readonly deletion?: WorkflowDeletionService,
  ) {}

  onModuleInit(): void {
    this.deletion?.onBeforeWorkflowsDelete(async (tenantId, workflowIds) => {
      const activeRuns = await this.prisma.workflowRun.findMany({
        where: {
          tenantId,
          workflowId: { in: [...workflowIds] },
          status: { in: ['QUEUED', 'RUNNING', 'AWAITING_CONFIRM', 'PAUSED_ALERT'] },
        },
        select: { id: true },
      });
      for (const run of activeRuns) {
        this.executor.abortActiveRun(run.id);
      }
    });
  }

  async startManualRun(
    origin: RequestOrigin,
    routineId: string,
    body: CreateRunRequest,
  ): Promise<RunView> {
    const { tenantId, userId } = origin;
    const routine = await this.prisma.workflow.findFirst({ where: { id: routineId, tenantId } });
    if (!routine) {
      throw new ElsyncError(
        'ROUTINE_NOT_FOUND',
        'Рутина не найдена',
        { routineId },
        { status: 404 },
      );
    }
    if (routine.status === 'ARCHIVED') {
      throw new ElsyncError(
        'ROUTINE_ARCHIVED_CONFLICT',
        'Архивную рутину нельзя запустить',
        { routineId },
        { status: 409 },
      );
    }
    if (!routine.enabled) {
      throw routineDisabledError(routineId);
    }

    const initialTarget = routine.status === 'DEMO' ? 'PREVIEW' : (body.target ?? 'MAIN');
    const versionId =
      initialTarget === 'PREVIEW'
        ? (routine.draftVersionId ?? routine.publishedVersionId)
        : (routine.publishedVersionId ?? routine.draftVersionId);
    if (!versionId) {
      throw new ElsyncError(
        'ROUTINE_VERSION_NOT_FOUND',
        'У рутины нет версии графа',
        { routineId },
        { status: 400 },
      );
    }

    const version = await this.prisma.workflowVersion.findFirst({
      where: { id: versionId, tenantId },
      select: { id: true, status: true, graph: true },
    });
    if (this.validator && version) {
      await this.validator.validate(tenantId, version.graph, { mode: 'strict' });
    }
    const previewJobId = await this.resolveActivePreviewJobId(
      tenantId,
      routine,
      version?.status ?? null,
      initialTarget,
    );
    const target = previewJobId !== null ? 'PREVIEW' : initialTarget;

    const runId = randomUUID();
    const runOrigin: OriginContext = {
      tenantId,
      namespace: `routine:${routineId}`,
      runId,
      sourceType: 'manual',
      triggeredAt: new Date().toISOString(),
      deviceId: origin.deviceId ?? LOCAL_SERVER_DEVICE_ID,
      ...(origin.accountId !== undefined && { accountId: origin.accountId }),
      userId,
    };

    const row = await this.prisma.workflowRun.create({
      data: {
        id: runId,
        tenantId,
        workflowId: routineId,
        workflowVersionId: versionId,
        status: 'QUEUED',
        target,
        previewJobId,
        triggerType: 'MANUAL',
        priority: computeRunPriority('MANUAL', routine.priority),
        origin: runOrigin as unknown as Prisma.InputJsonValue,
        reprocess: body.reprocess,
      },
    });

    await this.audit.record({
      tenantId,
      actor: { userId },
      action: 'run.create',
      target: `run:${runId}`,
      details: { routineId, target, triggerType: 'MANUAL', ...(previewJobId && { previewJobId }) },
    });

    this.realtime.publish(
      tenantId,
      'workflow.run.queued',
      { workflowRunId: runId, workflowId: routineId, status: 'QUEUED', target },
      { workflowId: routineId, runId },
    );

    await this.queue.dispatchRoutine(tenantId, routineId, previewJobId);
    const fresh = await this.prisma.workflowRun.findUnique({ where: { id: runId } });
    return toRunView(fresh ?? row);
  }

  private async resolveActivePreviewJobId(
    tenantId: string,
    routine: { id: string; worktreeJobId: string | null },
    versionStatus: string | null,
    target: 'MAIN' | 'PREVIEW',
  ): Promise<string | null> {
    if (process.env['ELSYNC_MODE']?.trim() === 'preview') {
      return process.env['PREVIEW_JOB_ID']?.trim() || null;
    }
    if (target !== 'PREVIEW' && versionStatus !== 'DEMO') {
      return null;
    }

    if (routine.worktreeJobId) {
      const linkedJob = await this.prisma.agentJob.findFirst({
        where: { id: routine.worktreeJobId, tenantId },
        include: { worktree: { select: { previewPort: true, status: true } } },
      });
      if (
        linkedJob?.worktree?.previewPort !== null &&
        linkedJob?.worktree?.previewPort !== undefined &&
        ['CREATING', 'ACTIVE', 'TESTING', 'READY'].includes(linkedJob.worktree.status)
      ) {
        return linkedJob.id;
      }
    }

    const activeWorktree = await this.prisma.worktree.findFirst({
      where: {
        tenantId,
        workflowId: routine.id,
        previewPort: { not: null },
        status: { in: ['CREATING', 'ACTIVE', 'TESTING', 'READY'] },
      },
      include: {
        agentJobs: {
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true },
        },
      },
    });
    return activeWorktree?.agentJobs[0]?.id ?? null;
  }

  async list(tenantId: string, query: RunsQuery): Promise<RunView[]> {
    const rows = await this.prisma.workflowRun.findMany({
      where: {
        tenantId,
        ...(query.routineId !== undefined && { workflowId: query.routineId }),
        ...(query.status !== undefined && { status: query.status }),
      },
      orderBy: { queuedAt: 'desc' },
      take: query.limit,
    });
    return rows.map(toRunView);
  }

  /** RunView (V2) → WorkflowRun (V3): `triggerNodeId` = `trigger_states.node_key` запуска. */
  async toWorkflowRuns(tenantId: string, runs: readonly RunView[]): Promise<WorkflowRun[]> {
    const triggerIds = [...new Set(runs.flatMap((r) => (r.triggerId ? [r.triggerId] : [])))];
    const states =
      triggerIds.length === 0
        ? []
        : await this.prisma.triggerState.findMany({
            where: { tenantId, id: { in: triggerIds } },
            select: { id: true, nodeKey: true },
          });
    const nodeKeyOf = new Map(states.map((s) => [s.id, s.nodeKey]));
    return runs.map((run) =>
      workflowRunFromRunView(run, run.triggerId ? (nodeKeyOf.get(run.triggerId) ?? null) : null),
    );
  }

  async getById(tenantId: string, runId: string): Promise<RunView> {
    const row = await this.prisma.workflowRun.findFirst({ where: { id: runId, tenantId } });
    if (!row) {
      throw new ElsyncError('RUN_NOT_FOUND', 'Запуск не найден', { runId }, { status: 404 });
    }
    return toRunView(row);
  }

  async listSteps(tenantId: string, runId: string, query: RunStepsQuery): Promise<RunStepView[]> {
    const run = await this.prisma.workflowRun.findFirst({
      where: { id: runId, tenantId },
      select: { id: true },
    });
    if (!run) {
      throw new ElsyncError('RUN_NOT_FOUND', 'Запуск не найден', { runId }, { status: 404 });
    }
    const rows = await this.prisma.workflowRunStep.findMany({
      where: {
        workflowRunId: runId,
        tenantId,
        ...(query.status !== undefined && { status: query.status }),
      },
      include: { runItem: { select: { itemKey: true, label: true } } },
      orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
      skip: query.offset,
      take: query.limit,
    });
    return rows.map((row) => ({
      id: row.id,
      runId: row.workflowRunId,
      runItemId: row.runItemId,
      itemKey: row.runItem.itemKey,
      itemLabel: row.runItem.label,
      nodeId: row.nodeKey,
      status: row.status,
      attempt: row.attempt,
      inputSnapshotId: row.inputSnapshotId,
      outputSnapshotId: row.outputSnapshotId,
      error: row.error ? (row.error as ErrorBody) : null,
      startedAt: row.startedAt ? row.startedAt.toISOString() : null,
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      durationMs: row.durationMs,
    }));
  }

  /** Снапшот входа/выхода шага (журнал шагов); снапшот чужого запуска/tenant → 404. */
  async getSnapshot(
    tenantId: string,
    runId: string,
    snapshotId: string,
  ): Promise<ExecutionSnapshotView> {
    const row = await this.prisma.executionSnapshot.findFirst({
      where: { id: snapshotId, workflowRunId: runId, tenantId },
      select: { id: true, workflowRunId: true, payload: true, createdAt: true },
    });
    if (!row) {
      throw new ElsyncError(
        'RUN_SNAPSHOT_NOT_FOUND',
        'Снапшот шага не найден',
        { runId, snapshotId },
        { status: 404 },
      );
    }
    // Узел снапшота: шаг, который его выдал (выход), иначе — шаг, принявший его на вход
    const step =
      (await this.prisma.workflowRunStep.findFirst({
        where: { tenantId, workflowRunId: runId, outputSnapshotId: snapshotId },
        select: { nodeKey: true },
      })) ??
      (await this.prisma.workflowRunStep.findFirst({
        where: { tenantId, workflowRunId: runId, inputSnapshotId: snapshotId },
        select: { nodeKey: true },
      }));
    if (!step) {
      throw new ElsyncError(
        'RUN_SNAPSHOT_NOT_FOUND',
        'Снапшот не принадлежит ни одному шагу запуска',
        { runId, snapshotId },
        { status: 404 },
      );
    }
    return toExecutionSnapshotView(row, step.nodeKey);
  }

  async cancel(tenantId: string, runId: string, actor: AuditActor): Promise<RunView> {
    const row = await this.prisma.workflowRun.findFirst({ where: { id: runId, tenantId } });
    if (!row) {
      throw new ElsyncError('RUN_NOT_FOUND', 'Запуск не найден', { runId }, { status: 404 });
    }
    if (
      row.status === 'SUCCEEDED' ||
      row.status === 'PARTIAL' ||
      row.status === 'FAILED' ||
      row.status === 'ABORTED'
    ) {
      return toRunView(row);
    }

    this.executor.abortActiveRun(runId);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.workflowRunStep.updateMany({
        where: {
          workflowRunId: runId,
          tenantId,
          status: { in: ['PENDING', 'RUNNING', 'AWAITING_CONFIRM'] },
        },
        data: { status: 'SKIPPED', finishedAt: new Date() },
      });
      await tx.workflowRunItem.updateMany({
        where: {
          workflowRunId: runId,
          tenantId,
          status: { in: ['PENDING', 'RUNNING', 'AWAITING_CONFIRM'] },
        },
        data: { status: 'SKIPPED' },
      });
      await tx.alert.updateMany({
        where: { workflowRunId: runId, tenantId, status: 'OPEN' },
        data: { status: 'RESOLVED', resolvedAt: new Date() },
      });
      const r = await tx.workflowRun.update({
        where: { id: runId },
        data: { status: 'ABORTED', finishedAt: new Date() },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'run.cancel',
          target: `run:${runId}`,
          details: {},
        },
        tx,
      );
      return r;
    });

    this.realtime.publish(
      tenantId,
      'workflow.run.finished',
      {
        workflowRunId: runId,
        workflowId: updated.workflowId,
        status: 'ABORTED',
        target: updated.target,
      },
      { workflowId: updated.workflowId, runId },
    );
    await this.queue.dispatchRoutine(tenantId, updated.workflowId, updated.previewJobId);
    return toRunView(updated);
  }

  async confirmStep(
    tenantId: string,
    runId: string,
    stepId: string,
    decision: ConfirmStepDecision,
    actor: AuditActor,
  ): Promise<RunView> {
    const step = await this.prisma.workflowRunStep.findFirst({
      where: { id: stepId, workflowRunId: runId, tenantId },
    });
    if (!step) {
      throw new ElsyncError(
        'RUN_STEP_NOT_FOUND',
        'Шаг запуска не найден',
        { runId, stepId },
        { status: 404 },
      );
    }
    if (step.status !== 'AWAITING_CONFIRM') {
      throw new ElsyncError(
        'RUN_STEP_NOT_AWAITING_CONFIRM_CONFLICT',
        `Шаг не ожидает подтверждения (статус ${step.status})`,
        { stepId, status: step.status },
        { status: 409 },
      );
    }

    if (decision === 'abort') {
      return this.cancel(tenantId, runId, actor);
    }

    const updatedRun = await this.prisma.$transaction(async (tx) => {
      if (decision === 'skip') {
        await tx.workflowRunStep.update({
          where: { id: stepId },
          data: { status: 'SKIPPED', finishedAt: new Date() },
        });
      } else {
        await tx.workflowRunStep.update({
          where: { id: stepId },
          data: { status: 'PENDING' },
        });
      }
      await tx.workflowRunItem.update({
        where: { id: step.runItemId },
        data: { status: 'PENDING' },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'run.step.confirm',
          target: `step:${stepId}`,
          details: { runId, decision },
        },
        tx,
      );
      return tx.workflowRun.update({
        where: { id: runId },
        data: { status: 'QUEUED' },
      });
    });

    await this.queue.dispatchRoutine(tenantId, updatedRun.workflowId, updatedRun.previewJobId);
    return toRunView(updatedRun);
  }
}

export function toRunView(row: RunRow): RunView {
  return {
    id: row.id,
    tenantId: row.tenantId,
    routineId: row.workflowId,
    routineVersionId: row.workflowVersionId,
    status: row.status,
    target: row.target,
    previewJobId: row.previewJobId,
    triggerType: triggerTypeFromV3(row.triggerType),
    triggerId: row.triggerId,
    priority: row.priority,
    origin: OriginContextSchema.parse(row.origin),
    itemsTotal: row.itemsTotal,
    itemsDone: row.itemsDone,
    itemsFailed: row.itemsFailed,
    itemsSkipped: row.itemsSkipped,
    reprocess: row.reprocess,
    queuedAt: row.queuedAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    error: row.error ? (row.error as ErrorBody) : null,
  };
}
