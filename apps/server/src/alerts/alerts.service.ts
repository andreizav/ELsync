import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AlertActionSchema,
  AlertChannelSchema,
  AlertResolutionSchema,
  AlertSchema,
  AlertSeveritySchema,
  ModelRefSchema,
  OriginContextSchema,
  type Alert,
  type AlertActionRequest,
  type AlertReplyRequest,
  type AlertsQuery,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { effectiveActions } from '../auth/access-policy.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { LlmGateway } from '../nodes/node-handler.js';
import { LLM_GATEWAY } from '../nodes/node-invoker.service.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';
import { toExecutionSnapshotView } from '../engine/execution-snapshot-view.js';
import { RunExecutorService } from '../engine/run-executor.service.js';
import { RunsQueueService, computeRunPriority } from '../engine/runs-queue.service.js';
import { RunsService } from '../engine/runs.service.js';
import { Prisma, type Alert as AlertRow } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  ALERT_DECISION_JSON_SCHEMA,
  buildAlertResolverMessages,
  parseAlertDecision,
} from './alert-resolver.js';

/** Кто принял решение по алерту: кнопка пользователя или ИИ-резолвер (`alert_resolver`). */
interface ResolutionSource {
  resolvedBy: 'user_button' | 'ai_resolver';
  note?: string;
  model?: string;
}

@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: NodeRegistry,
    private readonly queue: RunsQueueService,
    private readonly executor: RunExecutorService,
    private readonly runs: RunsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    @Optional() @Inject(LLM_GATEWAY) private readonly llm?: LlmGateway,
  ) {}

  async list(tenantId: string, query: AlertsQuery): Promise<Alert[]> {
    const rows = await this.prisma.alert.findMany({
      where: {
        tenantId,
        ...(query.status !== undefined && { status: query.status }),
      },
      include: { run: { select: { origin: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => toAlertDto(row, row.run.origin));
  }

  async getById(tenantId: string, id: string): Promise<Alert> {
    const row = await this.prisma.alert.findFirst({
      where: { id, tenantId },
      include: { run: { select: { origin: true } } },
    });
    if (!row) {
      throw new ElsyncError('ALERT_NOT_FOUND', 'Алерт не найден', { id }, { status: 404 });
    }
    return toAlertDto(row, row.run.origin);
  }

  async applyAction(
    auth: AuthContext,
    alertId: string,
    body: AlertActionRequest,
    source: ResolutionSource = { resolvedBy: 'user_button' },
  ): Promise<Alert> {
    const tenantId = auth.user.tenantId;
    const actor: AuditActor = { userId: auth.user.id };

    const alertRow = await this.prisma.alert.findFirst({
      where: { id: alertId, tenantId },
      include: {
        run: true,
        workflow: true,
        step: {
          include: {
            nodeInstance: { include: { nodeDefinition: true } },
          },
        },
      },
    });
    if (!alertRow) {
      throw new ElsyncError('ALERT_NOT_FOUND', 'Алерт не найден', { id: alertId }, { status: 404 });
    }
    if (alertRow.status !== 'OPEN') {
      throw new ElsyncError(
        'ALERT_ALREADY_RESOLVED_CONFLICT',
        `Алерт уже обработан (статус ${alertRow.status})`,
        { id: alertId, status: alertRow.status },
        { status: 409 },
      );
    }

    if (body.patchConfig !== undefined) {
      if (!effectiveActions(auth, [`routine:${alertRow.workflowId}`]).has('edit')) {
        throw new ElsyncError(
          'FORBIDDEN',
          'Правка config узла требует права «edit»',
          { action: 'edit', routineId: alertRow.workflowId },
          { status: 403 },
        );
      }
      const catalogItem = this.registry.toCatalogItem(alertRow.step.nodeInstance.nodeDefinition);
      const currentCfg =
        typeof alertRow.step.nodeInstance.config === 'object' &&
        alertRow.step.nodeInstance.config !== null &&
        !Array.isArray(alertRow.step.nodeInstance.config)
          ? (alertRow.step.nodeInstance.config as Record<string, unknown>)
          : {};
      const merged = { ...currentCfg, ...body.patchConfig };
      const validated = this.registry.validateConfig(
        catalogItem.manifest,
        merged,
        'NODE_CONFIG_INVALID',
      );
      await this.prisma.nodeInstance.update({
        where: { id: alertRow.step.nodeInstanceId },
        data: { config: validated as Prisma.InputJsonValue },
      });
    }

    const resolution = AlertResolutionSchema.parse({
      action: body.action,
      ...(body.patchConfig !== undefined && { patchConfig: body.patchConfig }),
      resolvedBy: source.resolvedBy,
      ...(source.note !== undefined && { note: source.note.slice(0, 4000) }),
      ...(source.model !== undefined && { model: source.model }),
    });

    if (body.action === 'abort_run') {
      const resolved = await this.prisma.alert.update({
        where: { id: alertId },
        data: {
          status: 'RESOLVED',
          resolution: resolution as unknown as Prisma.InputJsonValue,
          resolvedAt: new Date(),
        },
      });
      await this.runs.cancel(tenantId, alertRow.workflowRunId, actor);
      const dto = toAlertDto(resolved, alertRow.run.origin);
      this.realtime.publish(tenantId, 'alert.updated', dto);
      return dto;
    }

    if (body.action === 'retry') {
      const resolved = await this.prisma.$transaction(async (tx) => {
        const updatedAlert = await tx.alert.update({
          where: { id: alertId },
          data: {
            status: 'RESOLVED',
            resolution: resolution as unknown as Prisma.InputJsonValue,
            resolvedAt: new Date(),
          },
        });
        // Возобновляем строго с упавшего шага, сохраняя inputSnapshotId (§4.4)
        await tx.workflowRunStep.update({
          where: { id: alertRow.stepId },
          data: { status: 'PENDING', attempt: 0, error: Prisma.DbNull },
        });
        await tx.workflowRunItem.update({
          where: { id: alertRow.step.runItemId },
          data: { status: 'PENDING' },
        });
        const remainingOpen = await tx.alert.count({
          where: { tenantId, workflowRunId: alertRow.workflowRunId, status: 'OPEN' },
        });
        if (remainingOpen === 0) {
          await tx.workflowRun.update({
            where: { id: alertRow.workflowRunId },
            data: {
              status: 'QUEUED',
              priority: computeRunPriority('alert_retry', alertRow.workflow.priority),
            },
          });
        }
        await this.audit.record(
          {
            tenantId,
            actor,
            action: 'alert.retry',
            target: `alert:${alertId}`,
            details: { runId: alertRow.workflowRunId, stepId: alertRow.stepId },
          },
          tx,
        );
        return updatedAlert;
      });

      const dto = toAlertDto(resolved, alertRow.run.origin);
      this.realtime.publish(tenantId, 'alert.updated', dto);
      await this.queue.dispatchRoutine(tenantId, alertRow.workflowId, alertRow.run.previewJobId);
      return dto;
    }

    // skip_step (§4.4)
    const { resolvedAlert, shouldFinalize, shouldDispatch } = await this.prisma.$transaction(
      async (tx) => {
        const updatedAlert = await tx.alert.update({
          where: { id: alertId },
          data: {
            status: 'RESOLVED',
            resolution: resolution as unknown as Prisma.InputJsonValue,
            resolvedAt: new Date(),
          },
        });

        const versionEdges = await tx.edge.findMany({
          where: { workflowVersionId: alertRow.run.workflowVersionId, tenantId },
        });
        const downstreamKeys = collectDownstreamNodeKeys(alertRow.step.nodeKey, versionEdges);
        const keysToSkip = [alertRow.step.nodeKey, ...downstreamKeys];

        await tx.workflowRunStep.updateMany({
          where: {
            workflowRunId: alertRow.workflowRunId,
            runItemId: alertRow.step.runItemId,
            tenantId,
            nodeKey: { in: keysToSkip },
            status: { in: ['FAILED', 'PENDING', 'AWAITING_CONFIRM'] },
          },
          data: { status: 'SKIPPED', finishedAt: new Date() },
        });
        await tx.workflowRunItem.update({
          where: { id: alertRow.step.runItemId },
          data: { status: 'SKIPPED' },
        });

        const remainingOpen = await tx.alert.count({
          where: { tenantId, workflowRunId: alertRow.workflowRunId, status: 'OPEN' },
        });
        const remainingPending = await tx.workflowRunItem.count({
          where: {
            tenantId,
            workflowRunId: alertRow.workflowRunId,
            status: { in: ['PENDING', 'RUNNING', 'AWAITING_CONFIRM'] },
          },
        });

        let finalizeNow = false;
        let dispatchNow = false;
        if (remainingOpen === 0) {
          if (remainingPending > 0) {
            await tx.workflowRun.update({
              where: { id: alertRow.workflowRunId },
              data: { status: 'QUEUED' },
            });
            dispatchNow = true;
          } else {
            await tx.workflowRun.update({
              where: { id: alertRow.workflowRunId },
              data: { status: 'PARTIAL', finishedAt: new Date() },
            });
            finalizeNow = true;
          }
        }

        await this.audit.record(
          {
            tenantId,
            actor,
            action: 'alert.skip_step',
            target: `alert:${alertId}`,
            details: { runId: alertRow.workflowRunId, stepId: alertRow.stepId },
          },
          tx,
        );
        return {
          resolvedAlert: updatedAlert,
          shouldFinalize: finalizeNow,
          shouldDispatch: dispatchNow,
        };
      },
    );

    const dto = toAlertDto(resolvedAlert, alertRow.run.origin);
    this.realtime.publish(tenantId, 'alert.updated', dto);

    if (shouldFinalize) {
      const progress = await this.executor.computeAndSyncProgress(tenantId, alertRow.workflowRunId);
      this.realtime.publish(tenantId, 'workflow.run.progress', progress, {
        workflowId: alertRow.workflowId,
        runId: alertRow.workflowRunId,
      });
      this.realtime.publish(
        tenantId,
        'workflow.run.finished',
        {
          workflowRunId: alertRow.workflowRunId,
          workflowId: alertRow.workflowId,
          status: 'PARTIAL',
          target: alertRow.run.target,
        },
        { workflowId: alertRow.workflowId, runId: alertRow.workflowRunId },
      );
      await this.queue.dispatchRoutine(tenantId, alertRow.workflowId, alertRow.run.previewJobId);
    } else if (shouldDispatch) {
      await this.queue.dispatchRoutine(tenantId, alertRow.workflowId, alertRow.run.previewJobId);
    }

    return dto;
  }

  async reply(auth: AuthContext, alertId: string, body: AlertReplyRequest): Promise<Alert> {
    const tenantId = auth.user.tenantId;
    const actor: AuditActor = { userId: auth.user.id };
    const existing = await this.prisma.alert.findFirst({
      where: { id: alertId, tenantId },
      include: { run: { select: { origin: true } } },
    });
    if (!existing) {
      throw new ElsyncError('ALERT_NOT_FOUND', 'Алерт не найден', { id: alertId }, { status: 404 });
    }
    const updated = await this.prisma.alert.update({
      where: { id: alertId },
      data: { freeText: body.text },
    });
    await this.audit.record({
      tenantId,
      actor,
      action: 'alert.reply',
      target: `alert:${alertId}`,
      details: { length: body.text.length },
    });
    const dto = toAlertDto(updated, existing.run.origin);
    this.realtime.publish(tenantId, 'alert.updated', dto);

    if (updated.status !== 'OPEN') return dto;
    return (await this.resolveWithAi(auth, alertId, body.text)) ?? dto;
  }

  /**
   * ИИ-резолвер (§4.4, U03): при заданном профиле `alert_resolver` свободный текст и контекст
   * алерта уходят в `LlmGateway.complete` со Structured Output; решение применяется как кнопка
   * (`resolvedBy = 'ai_resolver'`) и возобновляет запуск ровно с упавшего шага.
   * Профиль пуст — резолвер выключен (`null`). Сбой модели или невалидный ответ — алерт остаётся
   * открытым для кнопок, причина — в аудите и логе (не молча).
   */
  private async resolveWithAi(
    auth: AuthContext,
    alertId: string,
    replyText: string,
  ): Promise<Alert | null> {
    const tenantId = auth.user.tenantId;
    if (!this.llm || !(await this.isResolverEnabled(tenantId))) return null;

    const alertRow = await this.prisma.alert.findFirst({
      where: { id: alertId, tenantId },
      include: { step: { include: { nodeInstance: { include: { nodeDefinition: true } } } } },
    });
    if (!alertRow) return null;
    const snapshot = alertRow.step.inputSnapshotId
      ? await this.prisma.executionSnapshot.findFirst({
          where: {
            id: alertRow.step.inputSnapshotId,
            tenantId,
            workflowRunId: alertRow.workflowRunId,
          },
        })
      : null;

    let failure: string;
    try {
      const result = await this.llm.complete({
        tenantId,
        purpose: 'alert_resolver',
        messages: buildAlertResolverMessages({
          alertId,
          title: alertRow.title,
          message: alertRow.message,
          elementKey: alertRow.step.nodeInstance.nodeDefinition.key,
          deviceId: alertRow.deviceId,
          accountId: alertRow.accountId,
          nodeConfig: alertRow.step.nodeInstance.config,
          error: alertRow.step.error,
          inputSnapshot: snapshot ? toExecutionSnapshotView(snapshot, alertRow.step.nodeKey) : null,
          replyText,
        }),
        schema: ALERT_DECISION_JSON_SCHEMA,
        routineId: alertRow.workflowId,
        runId: alertRow.workflowRunId,
        nodeId: alertRow.step.nodeKey,
      });
      const decision = parseAlertDecision(result.data, result.text);
      if (decision) {
        // Правка config требует «edit»; без права ИИ может только повторить/пропустить/прервать.
        const canEdit = effectiveActions(auth, [`routine:${alertRow.workflowId}`]).has('edit');
        const dropPatch = decision.patchConfig !== undefined && !canEdit;
        const note = [decision.note, dropPatch ? 'patchConfig отброшен: нет права edit' : null]
          .filter((part): part is string => Boolean(part))
          .join(' · ');
        return await this.applyAction(
          auth,
          alertId,
          {
            action: decision.action,
            ...(decision.patchConfig !== undefined &&
              !dropPatch && {
                patchConfig: decision.patchConfig,
              }),
          },
          { resolvedBy: 'ai_resolver', model: result.modelId, ...(note && { note }) },
        );
      }
      failure = 'ответ модели не прошёл AlertAiDecisionSchema';
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    this.logger.warn(`ИИ-резолвер не решил алерт ${alertId}: ${failure}`);
    await this.audit.record({
      tenantId,
      actor: { userId: auth.user.id },
      action: 'alert.ai_resolver_failed',
      target: `alert:${alertId}`,
      details: { reason: failure.slice(0, 500) },
    });
    return null;
  }

  private async isResolverEnabled(tenantId: string): Promise<boolean> {
    const profile = await this.prisma.modelProfile.findUnique({
      where: { tenantId_purpose: { tenantId, purpose: 'alert_resolver' } },
      select: { primary: true },
    });
    const primary = ModelRefSchema.nullable().safeParse(profile?.primary ?? null);
    return primary.success && primary.data !== null;
  }
}

function collectDownstreamNodeKeys(
  startKey: string,
  edges: Array<{ fromNodeKey: string; toNodeKey: string }>,
): string[] {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.fromNodeKey) ?? [];
    list.push(e.toNodeKey);
    adj.set(e.fromNodeKey, list);
  }
  const visited = new Set<string>();
  const queue = [...(adj.get(startKey) ?? [])];
  for (let k = queue.shift(); k !== undefined; k = queue.shift()) {
    if (visited.has(k)) continue;
    visited.add(k);
    for (const next of adj.get(k) ?? []) queue.push(next);
  }
  return [...visited];
}

function toAlertDto(row: AlertRow, rawOrigin: unknown): Alert {
  return AlertSchema.parse({
    id: row.id,
    runId: row.workflowRunId,
    stepId: row.stepId,
    routineId: row.workflowId,
    origin: OriginContextSchema.parse(rawOrigin),
    severity: AlertSeveritySchema.parse(row.severity),
    title: row.title,
    message: row.message,
    actions: row.actions.map((a) => AlertActionSchema.parse(a)),
    allowFreeText: row.allowFreeText,
    status: row.status,
    ...(row.resolution !== null && { resolution: AlertResolutionSchema.parse(row.resolution) }),
    channels: row.channels.map((c) => AlertChannelSchema.parse(c)),
  });
}
