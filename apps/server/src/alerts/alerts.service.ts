import { Injectable } from '@nestjs/common';
import {
  AlertActionSchema,
  AlertChannelSchema,
  AlertResolutionSchema,
  AlertSchema,
  AlertSeveritySchema,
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
import { ElementRegistry } from '../elements/element-registry.service.js';
import { RunExecutorService } from '../engine/run-executor.service.js';
import { RunsQueueService, computeRunPriority } from '../engine/runs-queue.service.js';
import { RunsService } from '../engine/runs.service.js';
import { Prisma, type Alert as AlertRow } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';

@Injectable()
export class AlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ElementRegistry,
    private readonly queue: RunsQueueService,
    private readonly executor: RunExecutorService,
    private readonly runs: RunsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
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

  async applyAction(auth: AuthContext, alertId: string, body: AlertActionRequest): Promise<Alert> {
    const tenantId = auth.user.tenantId;
    const actor: AuditActor = { userId: auth.user.id };

    const alertRow = await this.prisma.alert.findFirst({
      where: { id: alertId, tenantId },
      include: {
        run: true,
        routine: true,
        step: {
          include: {
            nodeInstance: { include: { elementDefinition: true } },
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
      if (!effectiveActions(auth, [`routine:${alertRow.routineId}`]).has('edit')) {
        throw new ElsyncError(
          'FORBIDDEN',
          'Правка config узла требует права «edit»',
          { action: 'edit', routineId: alertRow.routineId },
          { status: 403 },
        );
      }
      const catalogItem = this.registry.toCatalogItem(alertRow.step.nodeInstance.elementDefinition);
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
      resolvedBy: 'user_button',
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
      await this.runs.cancel(tenantId, alertRow.runId, actor);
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
        await tx.runStep.update({
          where: { id: alertRow.stepId },
          data: { status: 'PENDING', attempt: 0, error: Prisma.DbNull },
        });
        await tx.runItem.update({
          where: { id: alertRow.step.runItemId },
          data: { status: 'PENDING' },
        });
        const remainingOpen = await tx.alert.count({
          where: { tenantId, runId: alertRow.runId, status: 'OPEN' },
        });
        if (remainingOpen === 0) {
          await tx.run.update({
            where: { id: alertRow.runId },
            data: {
              status: 'QUEUED',
              priority: computeRunPriority('alert_retry', alertRow.routine.priority),
            },
          });
        }
        await this.audit.record(
          {
            tenantId,
            actor,
            action: 'alert.retry',
            target: `alert:${alertId}`,
            details: { runId: alertRow.runId, stepId: alertRow.stepId },
          },
          tx,
        );
        return updatedAlert;
      });

      const dto = toAlertDto(resolved, alertRow.run.origin);
      this.realtime.publish(tenantId, 'alert.updated', dto);
      await this.queue.dispatchRoutine(tenantId, alertRow.routineId, alertRow.run.previewJobId);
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
          where: { routineVersionId: alertRow.run.routineVersionId, tenantId },
        });
        const downstreamKeys = collectDownstreamNodeKeys(alertRow.step.nodeKey, versionEdges);
        const keysToSkip = [alertRow.step.nodeKey, ...downstreamKeys];

        await tx.runStep.updateMany({
          where: {
            runId: alertRow.runId,
            runItemId: alertRow.step.runItemId,
            tenantId,
            nodeKey: { in: keysToSkip },
            status: { in: ['FAILED', 'PENDING', 'AWAITING_CONFIRM'] },
          },
          data: { status: 'SKIPPED', finishedAt: new Date() },
        });
        await tx.runItem.update({
          where: { id: alertRow.step.runItemId },
          data: { status: 'SKIPPED' },
        });

        const remainingOpen = await tx.alert.count({
          where: { tenantId, runId: alertRow.runId, status: 'OPEN' },
        });
        const remainingPending = await tx.runItem.count({
          where: {
            tenantId,
            runId: alertRow.runId,
            status: { in: ['PENDING', 'RUNNING', 'AWAITING_CONFIRM'] },
          },
        });

        let finalizeNow = false;
        let dispatchNow = false;
        if (remainingOpen === 0) {
          if (remainingPending > 0) {
            await tx.run.update({ where: { id: alertRow.runId }, data: { status: 'QUEUED' } });
            dispatchNow = true;
          } else {
            await tx.run.update({
              where: { id: alertRow.runId },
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
            details: { runId: alertRow.runId, stepId: alertRow.stepId },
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
      const progress = await this.executor.computeAndSyncProgress(tenantId, alertRow.runId);
      this.realtime.publish(tenantId, 'run.progress', progress, {
        routineId: alertRow.routineId,
        runId: alertRow.runId,
      });
      this.realtime.publish(
        tenantId,
        'run.finished',
        {
          runId: alertRow.runId,
          routineId: alertRow.routineId,
          status: 'PARTIAL',
          target: alertRow.run.target,
        },
        { routineId: alertRow.routineId, runId: alertRow.runId },
      );
      await this.queue.dispatchRoutine(tenantId, alertRow.routineId, alertRow.run.previewJobId);
    } else if (shouldDispatch) {
      await this.queue.dispatchRoutine(tenantId, alertRow.routineId, alertRow.run.previewJobId);
    }

    return dto;
  }

  async reply(
    tenantId: string,
    alertId: string,
    body: AlertReplyRequest,
    actor: AuditActor,
  ): Promise<Alert> {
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
    return dto;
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
    runId: row.runId,
    stepId: row.stepId,
    routineId: row.routineId,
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
