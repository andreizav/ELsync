import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  MAIN_PORT,
  packSnapshot,
  routineNamespace,
  type ExecutionTriggerType,
  type INodeExecutionData,
  type OriginContext,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { RunsQueueService, computeRunPriority } from '../engine/runs-queue.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { DedupService, sha256Hex } from './dedup.service.js';

/** Item события до присвоения meta: json ≤ 256 КБ, бинарь — только ссылкой. */
export interface EventItemInput {
  json: Record<string, unknown>;
  binary?: INodeExecutionData['binary'];
  /** Стабильный ключ item (идемпотентность, журнал). */
  itemKey: string;
  label: string;
  /** Метки V2 `meta` (видны узлам как `labels`). */
  labels?: Record<string, string | number | boolean>;
}

export interface EventRunRequest {
  tenantId: string;
  workflowId: string;
  /** `trigger_states.id` опубликованной версии. */
  triggerStateId: string;
  triggerType: Extract<ExecutionTriggerType, 'webhook' | 'chat_command'>;
  items: EventItemInput[];
  /** Ключ дедупликации запроса (spec §5.3); повтор → `{ duplicate: true }` с прежним запуском. */
  dedup?: { externalId: string; contentSha256: string };
  userId?: string;
  /** Заранее выделенный id запуска (артефакты тела вебхука пишутся до создания запуска). */
  runId?: string;
}

export type EventRunResult =
  { duplicate: false; workflowRunId: string } | { duplicate: true; workflowRunId: string | null };

const RUN_TRIGGER_TYPE = { webhook: 'WEBHOOK', chat_command: 'CHAT_COMMAND' } as const;
const SOURCE_TYPE = { webhook: 'event', chat_command: 'messenger' } as const;

/**
 * Запуск от события (V3-15): вебхук и команда чата приносят items сами, поэтому запуск
 * создаётся уже «перечисленным» — item, снапшот выхода TRIGGER-узла (`{ main: [item] }`),
 * шаг триггера `SUCCEEDED` и `PENDING`-шаги достижимых узлов в одной транзакции, затем
 * постановка в `workflow_runs` (исполнение — воркер, spec §4.1).
 */
@Injectable()
export class EventRunService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runsQueue: RunsQueueService,
    private readonly realtime: RealtimeService,
    private readonly dedup: DedupService,
  ) {}

  /** SHA-256(tenantId | namespace | source | externalId | contentHash) — ключ ingestion (§5.3). */
  static dedupKey(
    tenantId: string,
    namespace: string,
    source: string,
    externalId: string,
    contentSha256: string,
  ): string {
    return sha256Hex(`${tenantId}|${namespace}|${source}|${externalId}|${contentSha256}`);
  }

  async start(request: EventRunRequest): Promise<EventRunResult> {
    const { tenantId, workflowId, triggerStateId } = request;
    const trigger = await this.prisma.triggerState.findFirst({
      where: { id: triggerStateId, tenantId, workflowId, enabled: true },
      include: {
        workflow: true,
        workflowVersion: {
          include: { nodeInstances: { include: { nodeDefinition: true } }, edges: true },
        },
      },
    });
    const workflow = trigger?.workflow;
    if (
      !trigger ||
      !workflow ||
      !workflow.enabled ||
      workflow.status !== 'PUBLISHED' ||
      workflow.publishedVersionId !== trigger.workflowVersionId
    ) {
      throw new ElsyncError(
        'WORKFLOW_NOT_ACTIVE',
        'Сценарий не опубликован или выключен',
        { workflowId },
        { status: 409 },
      );
    }
    const version = trigger.workflowVersion;
    const triggerNode = version.nodeInstances.find((n) => n.nodeKey === trigger.nodeKey);
    if (!triggerNode) {
      throw new ElsyncError(
        'GRAPH_TRIGGER_INVALID',
        'TRIGGER-узел активации не найден в опубликованной версии',
        { nodeKey: trigger.nodeKey },
        { status: 409 },
      );
    }

    const runId = request.runId ?? randomUUID();
    const namespace = routineNamespace(workflowId);
    let dedupKey: string | undefined;
    if (request.dedup) {
      dedupKey = EventRunService.dedupKey(
        tenantId,
        namespace,
        `${request.triggerType}:${trigger.nodeKey}`,
        request.dedup.externalId,
        request.dedup.contentSha256,
      );
      if (!(await this.dedup.tryAcquire(tenantId, namespace, dedupKey, runId))) {
        const existing = await this.prisma.dedupEntry.findUnique({
          where: { tenantId_namespace_dedupKey: { tenantId, namespace, dedupKey } },
          select: { workflowRunId: true },
        });
        return { duplicate: true, workflowRunId: existing?.workflowRunId ?? null };
      }
    }

    const triggeredAt = new Date().toISOString();
    const origin: OriginContext = {
      tenantId,
      namespace,
      runId,
      sourceType: SOURCE_TYPE[request.triggerType],
      triggeredAt,
      ...(request.userId !== undefined && { userId: request.userId }),
    };
    const reachable = reachableFrom(trigger.nodeKey, version.edges);
    const nodeIdByKey = new Map(version.nodeInstances.map((n) => [n.nodeKey, n.id]));

    const seed = this.prisma.$transaction(async (tx) => {
      await tx.workflowRun.create({
        data: {
          id: runId,
          tenantId,
          workflowId,
          workflowVersionId: version.id,
          status: 'QUEUED',
          target: 'MAIN',
          triggerType: RUN_TRIGGER_TYPE[request.triggerType],
          triggerId: trigger.id,
          priority: computeRunPriority('EVENT', workflow.priority),
          origin: origin as unknown as Prisma.InputJsonValue,
          itemsTotal: request.items.length,
          // Items уже созданы здесь — раннер не перечисляет TRIGGER-узлы
          enumeratedAt: new Date(),
        },
      });
      for (const input of request.items) {
        const itemId = randomUUID();
        const item: INodeExecutionData = {
          json: input.json,
          ...(input.binary !== undefined && { binary: input.binary }),
          meta: {
            itemId,
            itemKey: input.itemKey,
            rootItemId: itemId,
            kind: 'json',
            origin: {
              tenantId,
              namespace,
              workflowRunId: runId,
              triggerType: request.triggerType,
              triggeredAt,
              ...(request.userId !== undefined && { userId: request.userId }),
            },
            lineage: [],
            producedBy: {
              nodeId: triggerNode.nodeKey,
              nodeKey: triggerNode.nodeDefinition.key,
              nodeVersion: triggerNode.nodeDefinition.version,
            },
            labels: {
              ...(input.labels ?? {}),
              ...(dedupKey !== undefined && { dedupKey }),
            },
          },
        };
        const runItem = await tx.workflowRunItem.create({
          data: {
            tenantId,
            workflowRunId: runId,
            itemKey: input.itemKey,
            label: input.label.slice(0, 200),
            status: reachable.length === 0 ? 'SUCCEEDED' : 'PENDING',
          },
        });
        await tx.executionSnapshot.create({
          data: {
            id: itemId,
            tenantId,
            workflowRunId: runId,
            payload: packSnapshot({ [MAIN_PORT]: [item] }) as unknown as Prisma.InputJsonValue,
          },
        });
        const now = new Date();
        await tx.workflowRunStep.create({
          data: {
            tenantId,
            workflowRunId: runId,
            runItemId: runItem.id,
            nodeInstanceId: triggerNode.id,
            nodeKey: triggerNode.nodeKey,
            status: 'SUCCEEDED',
            attempt: 1,
            outputSnapshotId: itemId,
            startedAt: now,
            finishedAt: now,
            durationMs: 0,
          },
        });
        for (const nodeKey of reachable) {
          const nodeInstanceId = nodeIdByKey.get(nodeKey);
          if (!nodeInstanceId) continue;
          await tx.workflowRunStep.create({
            data: {
              tenantId,
              workflowRunId: runId,
              runItemId: runItem.id,
              nodeInstanceId,
              nodeKey,
              status: 'PENDING',
              attempt: 0,
            },
          });
        }
      }
    });
    try {
      await seed;
    } catch (error) {
      // Запуск не создан — ключ дедупликации освобождается для повтора запроса
      if (dedupKey !== undefined) await this.dedup.markFailed(tenantId, namespace, dedupKey);
      throw error;
    }

    this.realtime.publish(
      tenantId,
      'workflow.run.queued',
      { workflowRunId: runId, workflowId, status: 'QUEUED', target: 'MAIN' },
      { workflowId, runId },
    );
    await this.runsQueue.dispatchRoutine(tenantId, workflowId);
    return { duplicate: false, workflowRunId: runId };
  }
}

/** Узлы, достижимые из `start` по рёбрам (без самого `start`). */
export function reachableFrom(
  start: string,
  edges: ReadonlyArray<{ fromNodeKey: string; toNodeKey: string }>,
): string[] {
  const seen = new Set<string>();
  const queue = edges.filter((e) => e.fromNodeKey === start).map((e) => e.toNodeKey);
  for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
    if (seen.has(key)) continue;
    seen.add(key);
    for (const e of edges) if (e.fromNodeKey === key) queue.push(e.toNodeKey);
  }
  return [...seen];
}
