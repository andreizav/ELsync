import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  MAIN_PORT,
  OriginContextSchema,
  PipelineDataPayloadSchema,
  WorkflowRunProgressSchema,
  fromLegacyPayload,
  nodePortNames,
  packSnapshot,
  snapshotItems,
  toLegacyPayload,
  unpackSnapshot,
  type ErrorBody,
  type INodeExecutionData,
  type NodeInput,
  type NodeKind,
  type NodePortNames,
  type OriginContext,
  type PayloadKind,
  type PipelineDataPayload,
  type RunStatus,
  type SnapshotPorts,
  type WorkflowRunProgress,
} from '@elsync/shared';
import { AuditService } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_OWNER_USER_ID } from '../database/seed-database.js';
import { ArtifactsService } from '../nodes/artifacts.service.js';
import {
  isActionHandlerV3,
  type ElementContext,
  type LlmGateway,
  type ReceiverHandler,
  type TransferReceipt,
  type SourceHandler,
} from '../nodes/node-handler.js';
import {
  LLM_GATEWAY,
  createScopedLlmGateway,
  createScopedLogger,
} from '../nodes/node-invoker.service.js';
import {
  WorkflowActionAdapter,
  type UnifiedManipulatorHandler,
} from '../nodes/workflow-action.adapter.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { DedupService, sha256Hex } from '../triggers/dedup.service.js';
import { WriteLedgerService } from '../triggers/write-ledger.service.js';
import {
  BRANCH_INACTIVE,
  DELIVERED_PORT,
  collectNodeInput,
  countPortItems,
  deliveredReceipts,
  indexItems,
  isBranchInactive,
  itemLabel,
  legacyOutputItem,
  lineageHistory,
  nodeOutputToPorts,
  orderedInput,
  type DagEdge,
} from './dag-items.js';
import {
  checkMoveReceipts,
  decideLocalDelete,
  readTransferMode,
  requireMatchingReceipt,
  type MoveReceiptsVerdict,
  type TransferMode,
} from './move-to-cloud.js';

/** Узел версии сценария для раннера: строка `node_instances` + каталог + порты. */
interface DagNode {
  id: string;
  nodeKey: string;
  config: unknown;
  contextMode: 'result_only' | 'full_history';
  preserveIncomingKind: boolean;
  nodeDefinition: {
    key: string;
    version: string;
    kind: string;
    inputKinds: string[];
    outputKinds: string[];
  };
  ports: NodePortNames;
}

/** Item триггера, породивший root item: дедуп и MOVE_TO_CLOUD (метки V2 `meta`). */
interface SourceInfo {
  nodeKey: string;
  stepId: string | null;
  dedupKey: string | undefined;
  contentSha256: string | undefined;
  sourcePath: string | undefined;
  transferMode: TransferMode;
}

/** Бейджи веток: все выходные порты узла (неактивные — 0) + фактические порты снапшота. */
function outputPortCounts(
  output: SnapshotPorts,
  declared: readonly string[],
): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(declared.map((p) => [p, 0]));
  for (const [port, items] of Object.entries(output)) counts[port] = items.length;
  return counts;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function sourceInfo(ports: SnapshotPorts, node: DagNode, stepId: string | null = null): SourceInfo {
  const item = snapshotItems(ports)[0];
  return {
    nodeKey: node.nodeKey,
    stepId,
    dedupKey: asString(itemLabel(item, 'dedupKey')),
    contentSha256: asString(itemLabel(item, 'contentSha256')),
    sourcePath: asString(itemLabel(item, 'sourcePath')),
    transferMode: asString(itemLabel(item, 'dedupKey')) ? readTransferMode(node.config) : 'COPY',
  };
}

function portsOf(def: { kind: string; inputPorts: unknown; outputPorts: unknown }): NodePortNames {
  const list = (raw: unknown): { name: string }[] | null =>
    Array.isArray(raw)
      ? raw.filter(
          (p): p is { name: string } =>
            typeof p === 'object' &&
            p !== null &&
            typeof (p as { name?: unknown }).name === 'string',
        )
      : null;
  return nodePortNames(def.kind as NodeKind, list(def.inputPorts), list(def.outputPorts));
}

const PROGRESS_THROTTLE_MS = 250;
/** Период проверки отмены запуска в БД (отмена из другого процесса). */
const ABORT_POLL_MS = 1_000;

function parseRetryDelaysMs(): number[] {
  const raw = process.env['ENGINE_RETRY_DELAYS_MS']?.trim();
  if (raw) {
    const parsed = raw
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n >= 0);
    if (parsed.length > 0) return parsed;
  }
  return [2000, 8000, 30_000];
}

function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ElsyncError) return error.toBody();
  if (error instanceof Error) {
    return { code: 'STEP_EXECUTION_FAILED', message: error.message || 'Ошибка выполнения шага' };
  }
  return { code: 'STEP_EXECUTION_FAILED', message: String(error) };
}

function extractItemLabel(payload: PipelineDataPayload): string {
  const firstFile = payload.files?.[0];
  if (firstFile) return firstFile.name;
  if (typeof payload.data === 'string' && payload.data.length > 0) {
    return payload.data.slice(0, 120);
  }
  return payload.itemKey.slice(0, 120);
}

/**
 * Исполнитель запусков рутины (§4.2–4.4):
 * - перечисление источника (`countHint`, `enumerate`) и дедупликация в рамках run;
 * - параллелизм items (`ITEM_CONCURRENCY`, default 4) и топологический проход по DAG (fan-out);
 * - `PayloadSnapshot` до/после шага, `contextMode = full_history`, `preserveIncomingKind`;
 * - `step_confirm` (`AWAITING_CONFIRM`), ретраи, `PAUSED_ALERT` + `Alert`;
 * - троттленный `run.progress` (250 мс) и финализация (`SUCCEEDED | PARTIAL | FAILED | ABORTED`).
 */
@Injectable()
export class RunExecutorService {
  private readonly logger = new Logger(RunExecutorService.name);
  private readonly activeAbortControllers = new Map<string, AbortController>();
  private readonly itemConcurrency = Math.max(1, Number(process.env['ITEM_CONCURRENCY'] ?? 4) || 4);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: NodeRegistry,
    private readonly secrets: SecretsService,
    private readonly artifacts: ArtifactsService,
    private readonly realtime: RealtimeService,
    private readonly writeLedger: WriteLedgerService,
    private readonly dedup: DedupService,
    private readonly audit: AuditService,
    @Optional() @Inject(LLM_GATEWAY) private readonly llmDelegate?: LlmGateway,
  ) {}

  abortActiveRun(runId: string): void {
    this.activeAbortControllers.get(runId)?.abort();
  }

  async execute(runId: string): Promise<void> {
    const run = await this.prisma.workflowRun.findUnique({ where: { id: runId } });
    if (!run) return;
    if (
      run.status === 'SUCCEEDED' ||
      run.status === 'PARTIAL' ||
      run.status === 'FAILED' ||
      run.status === 'ABORTED'
    ) {
      return;
    }

    const routine = await this.prisma.workflow.findFirst({
      where: { id: run.workflowId, tenantId: run.tenantId },
    });
    const version = await this.prisma.workflowVersion.findFirst({
      where: { id: run.workflowVersionId, tenantId: run.tenantId },
      include: {
        nodeInstances: { include: { nodeDefinition: true } },
        edges: true,
      },
    });
    if (!routine || !version) {
      await this.failRunConfig(
        run.tenantId,
        run.id,
        run.workflowId,
        run.target,
        'Версия рутины не найдена',
      );
      return;
    }

    const ac = new AbortController();
    this.activeAbortControllers.set(runId, ac);
    // Отмена из другого процесса (основной сервер ↔ превью-инстанс): следим за статусом в БД
    const abortWatch = setInterval(() => {
      void this.prisma.workflowRun
        .findFirst({ where: { id: runId, tenantId: run.tenantId }, select: { status: true } })
        .then((row) => {
          if (row?.status === 'ABORTED') ac.abort();
        })
        .catch((error: unknown) => {
          this.logger.warn(`Проверка отмены запуска ${runId}: ${describeError(error)}`);
        });
    }, ABORT_POLL_MS);
    abortWatch.unref();

    try {
      if (run.status === 'QUEUED') {
        await this.prisma.workflowRun.update({
          where: { id: runId },
          data: { status: 'RUNNING', startedAt: run.startedAt ?? new Date() },
        });
        this.realtime.publish(
          run.tenantId,
          'workflow.run.started',
          {
            workflowRunId: runId,
            workflowId: run.workflowId,
            status: 'RUNNING',
            target: run.target,
          },
          { workflowId: run.workflowId, runId },
        );
      }

      const origin = OriginContextSchema.parse(run.origin);
      const nodeByKey = new Map<string, DagNode>(
        version.nodeInstances.map((n) => [n.nodeKey, { ...n, ports: portsOf(n.nodeDefinition) }]),
      );
      const outgoingByKey = new Map<string, string[]>();
      for (const n of version.nodeInstances) outgoingByKey.set(n.nodeKey, []);
      // V3-13: рёбра с портами; строки без портов (v1) — `main → main`
      const edges: DagEdge[] = version.edges.map((e) => ({
        from: e.fromNodeKey,
        fromPort: e.fromPort ?? MAIN_PORT,
        to: e.toNodeKey,
        toPort: e.toPort ?? MAIN_PORT,
      }));
      for (const e of edges) {
        const targets = outgoingByKey.get(e.from);
        if (targets && !targets.includes(e.to)) targets.push(e.to);
      }
      const topoKeys = topologicalSortKeys(
        version.nodeInstances.map((n) => n.nodeKey),
        outgoingByKey,
      );

      // Перечисление идемпотентно: при рестарте посреди enumerate уже созданные items пропускаются,
      // недостающие досоздаются; после полного прохода ставится `enumeratedAt`.
      if (run.enumeratedAt === null) {
        // V3-15: запуск от активации (cron, папка, Drive) перечисляет только свой TRIGGER-узел
        const triggerNodeKey = run.triggerId
          ? (
              await this.prisma.triggerState.findFirst({
                where: { id: run.triggerId, tenantId: run.tenantId },
                select: { nodeKey: true },
              })
            )?.nodeKey
          : undefined;
        const ownTrigger = version.nodeInstances.some((n) => n.nodeKey === triggerNodeKey);
        await this.enumerateSources(
          runId,
          run.tenantId,
          routine.id,
          run.reprocess,
          origin,
          ownTrigger
            ? version.nodeInstances.filter(
                (n) => n.nodeDefinition.kind !== 'TRIGGER' || n.nodeKey === triggerNodeKey,
              )
            : version.nodeInstances,
          topoKeys,
          outgoingByKey,
          ac.signal,
        );
      }

      const confirmScope = await this.loadConfirmScope(run.tenantId);

      // Загружаем только незавершённые items (SUCCEEDED и SKIPPED при retry/recovery не трогаем)
      const pendingItems = await this.prisma.workflowRunItem.findMany({
        where: {
          workflowRunId: runId,
          tenantId: run.tenantId,
          status: { notIn: ['SUCCEEDED', 'SKIPPED'] },
        },
        orderBy: { id: 'asc' },
      });

      let lastProgressAt = 0;
      const emitProgressThrottled = async (force = false): Promise<void> => {
        const now = Date.now();
        if (!force && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
        lastProgressAt = now;
        const progress = await this.computeAndSyncProgress(run.tenantId, runId);
        this.realtime.publish(run.tenantId, 'workflow.run.progress', progress, {
          workflowId: run.workflowId,
          runId,
        });
      };

      await runWithConcurrency(pendingItems, this.itemConcurrency, async (item) => {
        if (ac.signal.aborted) return;
        await this.executeItem({
          tenantId: run.tenantId,
          runId,
          routineId: routine.id,
          executionMode: routine.executionMode,
          confirmScope,
          origin,
          item,
          topoKeys,
          nodeByKey,
          edges,
          signal: ac.signal,
        });
        await emitProgressThrottled(false);
      });

      await this.finalizePass(run.tenantId, runId, routine.id, run.target, ac.signal.aborted);
    } catch (error) {
      const errorBody = toErrorBody(error);
      await this.prisma.workflowRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          finishedAt: new Date(),
          error: errorBody as unknown as Prisma.InputJsonValue,
        },
      });
      this.realtime.publish(
        run.tenantId,
        'workflow.run.finished',
        { workflowRunId: runId, workflowId: run.workflowId, status: 'FAILED', target: run.target },
        { workflowId: run.workflowId, runId },
      );
    } finally {
      clearInterval(abortWatch);
      this.activeAbortControllers.delete(runId);
    }
  }

  private async enumerateSources(
    runId: string,
    tenantId: string,
    routineId: string,
    reprocess: boolean,
    origin: OriginContext,
    nodeInstances: Array<{
      id: string;
      nodeKey: string;
      config: unknown;
      contextMode: 'result_only' | 'full_history';
      preserveIncomingKind: boolean;
      nodeDefinition: { key: string; version: string; kind: string };
    }>,
    topoKeys: string[],
    outgoingByKey: Map<string, string[]>,
    signal: AbortSignal,
  ): Promise<void> {
    const sourceNodes = nodeInstances.filter((n) => n.nodeDefinition.kind === 'TRIGGER');
    const nodeByKey = new Map(nodeInstances.map((n) => [n.nodeKey, n]));
    // Items, созданные до обрыва перечисления (рестарт процесса), — не дублируем
    const existingItems = new Map(
      (
        await this.prisma.workflowRunItem.findMany({
          where: { workflowRunId: runId, tenantId },
          select: { itemKey: true, status: true },
        })
      ).map((i) => [i.itemKey, i.status]),
    );

    // countHint для «0 / 100» до старта
    let totalHint: number | null = null;
    for (const src of sourceNodes) {
      const handler = this.registry.getHandler(
        src.nodeDefinition.key,
        src.nodeDefinition.version,
      ) as SourceHandler | undefined;
      if (!handler) {
        throw new ElsyncError(
          'ELEMENT_HANDLER_MISSING',
          `Обработчик источника ${src.nodeDefinition.key}@${src.nodeDefinition.version} не найден`,
        );
      }
      if (handler.countHint) {
        const ctx = this.buildContext(tenantId, runId, routineId, src, origin, signal);
        const hint = await handler.countHint(ctx);
        if (hint !== undefined) totalHint = (totalHint ?? 0) + hint;
      }
    }

    if (totalHint !== null && existingItems.size === 0) {
      await this.prisma.workflowRun.update({
        where: { id: runId },
        data: { itemsTotal: totalHint },
      });
      const initialProgress = await this.computeAndSyncProgress(tenantId, runId);
      this.realtime.publish(tenantId, 'workflow.run.progress', initialProgress, {
        workflowId: routineId,
        runId,
      });
    }

    for (const src of sourceNodes) {
      if (signal.aborted) break;
      const handler = this.registry.getHandler(
        src.nodeDefinition.key,
        src.nodeDefinition.version,
      ) as SourceHandler;
      const ctx = this.buildContext(tenantId, runId, routineId, src, origin, signal);
      const reachable = collectReachableDownstream(src.nodeKey, topoKeys, outgoingByKey);

      for await (const rawPayload of handler.enumerate(ctx)) {
        if (signal.aborted) break;
        const parsedPayload = PipelineDataPayloadSchema.parse(rawPayload);
        const normalizedPathOrId = String(
          parsedPayload.meta['normalizedPathOrId'] ?? parsedPayload.itemKey,
        );
        const contentSha256 = String(
          parsedPayload.meta['contentSha256'] ??
            parsedPayload.files?.[0]?.sha256 ??
            sha256Hex(JSON.stringify(parsedPayload.data ?? parsedPayload.itemKey)),
        );
        const dedupKey =
          typeof parsedPayload.meta['dedupKey'] === 'string'
            ? parsedPayload.meta['dedupKey']
            : this.dedup.computeDedupKey({
                normalizedPathOrId,
                contentSha256,
                routineId,
                nodeKey: src.nodeKey,
                runId,
                reprocess,
              });

        const acquired = await this.dedup.tryAcquire(tenantId, origin.namespace, dedupKey, runId);
        if (!acquired) continue;

        const existingStatus = existingItems.get(parsedPayload.itemKey);
        if (existingStatus !== undefined) {
          if (existingStatus === 'SUCCEEDED') {
            await this.dedup.markDone(tenantId, origin.namespace, dedupKey);
          }
          continue;
        }

        const payload: PipelineDataPayload = {
          ...parsedPayload,
          meta: { ...parsedPayload.meta, dedupKey },
        };
        existingItems.set(payload.itemKey, reachable.length === 0 ? 'SUCCEEDED' : 'PENDING');

        await this.prisma.$transaction(async (tx) => {
          const item = await tx.workflowRunItem.create({
            data: {
              tenantId,
              workflowRunId: runId,
              itemKey: payload.itemKey,
              label: extractItemLabel(payload),
              status: reachable.length === 0 ? 'SUCCEEDED' : 'PENDING',
            },
          });
          // V3-13: выход триггера — батч `{ main: [item] }`; id снапшота = itemId триггера
          await tx.executionSnapshot.upsert({
            where: { id: payload.payloadId },
            create: {
              id: payload.payloadId,
              tenantId,
              workflowRunId: runId,
              payload: packSnapshot({
                [MAIN_PORT]: [fromLegacyPayload(payload)],
              }) as unknown as Prisma.InputJsonValue,
            },
            update: {},
          });
          const now = new Date();
          await tx.workflowRunStep.create({
            data: {
              tenantId,
              workflowRunId: runId,
              runItemId: item.id,
              nodeInstanceId: src.id,
              nodeKey: src.nodeKey,
              status: 'SUCCEEDED',
              attempt: 1,
              outputSnapshotId: payload.payloadId,
              startedAt: now,
              finishedAt: now,
              durationMs: 0,
            },
          });
          for (const targetKey of reachable) {
            const targetNode = nodeByKey.get(targetKey);
            if (!targetNode) continue;
            // Вход шага собирается по портам при исполнении (fan-in — из нескольких родителей)
            await tx.workflowRunStep.create({
              data: {
                tenantId,
                workflowRunId: runId,
                runItemId: item.id,
                nodeInstanceId: targetNode.id,
                nodeKey: targetKey,
                status: 'PENDING',
                attempt: 0,
              },
            });
          }
        });
        if (reachable.length === 0) {
          await this.dedup.markDone(tenantId, origin.namespace, dedupKey);
        }
      }
    }

    if (signal.aborted) return;
    await this.prisma.workflowRun.update({
      where: { id: runId },
      data: { itemsTotal: existingItems.size, enumeratedAt: new Date() },
    });
    const progress = await this.computeAndSyncProgress(tenantId, runId);
    this.realtime.publish(tenantId, 'workflow.run.progress', progress, {
      workflowId: routineId,
      runId,
    });
  }

  private async executeItem(params: {
    tenantId: string;
    runId: string;
    routineId: string;
    executionMode: 'auto' | 'step_confirm';
    confirmScope: 'first_item' | 'every_item';
    origin: OriginContext;
    item: { id: string; itemKey: string; label: string; status: string };
    topoKeys: string[];
    nodeByKey: Map<string, DagNode>;
    edges: DagEdge[];
    signal: AbortSignal;
  }): Promise<void> {
    const {
      tenantId,
      runId,
      routineId,
      executionMode,
      confirmScope,
      origin,
      item,
      topoKeys,
      nodeByKey,
      edges,
      signal,
    } = params;

    const steps = await this.prisma.workflowRunStep.findMany({
      where: { workflowRunId: runId, runItemId: item.id, tenantId },
    });
    const stepByNodeKey = new Map(steps.map((s) => [s.nodeKey, s]));
    /** Выходы узлов этого root item по портам (`fromPort` → items). */
    const outputs = new Map<string, SnapshotPorts>();
    /** Узлы, пропущенные решением пользователя (skip_step) — пропуск распространяется вниз. */
    const userSkipped = new Set<string>();

    await this.prisma.workflowRunItem.update({
      where: { id: item.id },
      data: { status: 'RUNNING' },
    });

    let source: SourceInfo | null = null;

    for (const nodeKey of topoKeys) {
      if (signal.aborted) return;
      const step = stepByNodeKey.get(nodeKey);
      if (!step) continue;

      const node = nodeByKey.get(nodeKey);
      if (!node) continue;
      if (step.status === 'SUCCEEDED') {
        if (step.outputSnapshotId) {
          const ports = await this.loadSnapshotPorts(tenantId, runId, step.outputSnapshotId);
          if (ports) outputs.set(nodeKey, ports);
          if (node.nodeDefinition.kind === 'TRIGGER' && ports && !source) {
            source = sourceInfo(ports, node, step.id);
          }
        }
        continue;
      }

      if (step.status === 'SKIPPED') {
        if (!isBranchInactive(step.error)) userSkipped.add(nodeKey);
        continue;
      }

      const parentKeys = edges.filter((e) => e.to === nodeKey).map((e) => e.from);

      // Вход: сохранённый снапшот (retry/recovery/подтверждение) или выходы родителей по портам
      let input: SnapshotPorts | null = step.inputSnapshotId
        ? await this.loadSnapshotPorts(tenantId, runId, step.inputSnapshotId)
        : null;
      if (!input) input = collectNodeInput(nodeKey, edges, outputs);
      if (countPortItems(input) === 0) {
        // Ветка не активирована (If, пустой выход) — не ошибка; пропуск пользователем — распространяем
        const propagated = parentKeys.some((k) => userSkipped.has(k));
        await this.prisma.workflowRunStep.update({
          where: { id: step.id },
          data: {
            status: 'SKIPPED',
            finishedAt: new Date(),
            error: propagated
              ? Prisma.DbNull
              : ({
                  code: BRANCH_INACTIVE,
                  message: 'Ветка не активирована: на вход не пришло ни одного item',
                } as Prisma.InputJsonValue),
          },
        });
        if (propagated) userSkipped.add(nodeKey);
        continue;
      }

      if (!step.inputSnapshotId) {
        const inputSnapshotId = await this.saveSnapshot(tenantId, runId, input);
        await this.prisma.workflowRunStep.update({
          where: { id: step.id },
          data: { inputSnapshotId },
        });
        step.inputSnapshotId = inputSnapshotId;
      }

      // step_confirm (§4.3)
      if (executionMode === 'step_confirm') {
        const decision = await this.shouldPauseForConfirm(
          tenantId,
          runId,
          step.id,
          nodeKey,
          confirmScope,
        );
        if (decision === 'defer') {
          // Подтверждение этого узла уже ждёт другой item — этот item ждёт решения (шаг остаётся PENDING)
          await this.prisma.workflowRunItem.update({
            where: { id: item.id },
            data: { status: 'PENDING' },
          });
          return;
        }
        if (decision === 'pause') {
          await this.prisma.workflowRunStep.update({
            where: { id: step.id },
            data: { status: 'AWAITING_CONFIRM' },
          });
          // Не перетираем QUEUED, выставленный параллельным подтверждением/retry
          await this.prisma.workflowRun.updateMany({
            where: { id: runId, status: 'RUNNING' },
            data: { status: 'AWAITING_CONFIRM' },
          });
          await this.prisma.workflowRunItem.update({
            where: { id: item.id },
            data: { status: 'AWAITING_CONFIRM' },
          });
          this.realtime.publish(
            tenantId,
            'workflow.run.step.updated',
            {
              workflowRunId: runId,
              stepId: step.id,
              nodeId: nodeKey,
              itemKey: item.itemKey,
              rootItemId: item.id,
              status: 'AWAITING_CONFIRM',
              attempt: step.attempt,
            },
            { runId },
          );
          const first = snapshotItems(input)[0];
          this.realtime.publish(
            tenantId,
            'workflow.run.step.awaiting_confirm',
            {
              workflowRunId: runId,
              stepId: step.id,
              nodeId: nodeKey,
              itemLabel: item.label,
              rootItemId: item.id,
              inputPreview: {
                kind: first?.meta?.kind ?? 'json',
                items: countPortItems(input),
                data: first?.json,
                files: Object.values(first?.binary ?? {}).map((f) => f.fileName),
              },
            },
            { runId },
          );
          return;
        }
      }

      const ctx = this.buildContext(tenantId, runId, routineId, node, origin, signal);
      const stepOutcome = await this.executeStepWithRetries({
        tenantId,
        runId,
        routineId,
        item,
        stepId: step.id,
        node,
        input,
        history: node.contextMode === 'full_history' ? indexItems(outputs) : null,
        origin,
        ctx,
        signal,
        dedupKey: source?.dedupKey,
        moveToCloud:
          node.nodeDefinition.kind === 'DESTINATION' && source?.transferMode === 'MOVE_TO_CLOUD'
            ? { sourceSha256: source.contentSha256 }
            : undefined,
      });

      if (!stepOutcome.ok) {
        // Шаг упал после всех попыток → PAUSED_ALERT, остальные независимые items продолжают работу
        return;
      }
      outputs.set(nodeKey, stepOutcome.output);
      if (node.nodeDefinition.kind === 'TRIGGER' && !source) {
        source = sourceInfo(stepOutcome.output, node, step.id);
      }
    }

    // Проверяем финальный статус всех шагов этого item
    const refreshedSteps = await this.prisma.workflowRunStep.findMany({
      where: { workflowRunId: runId, runItemId: item.id, tenantId },
      select: { id: true, nodeKey: true, status: true, error: true },
    });
    const anyFailed = refreshedSteps.some((s) => s.status === 'FAILED');
    const anyWaiting = refreshedSteps.some((s) => s.status === 'AWAITING_CONFIRM');
    const anyPending = refreshedSteps.some((s) => s.status === 'PENDING' || s.status === 'RUNNING');
    // Неактивная ветка If — штатный исход, item не становится SKIPPED/PARTIAL
    const anySkipped = refreshedSteps.some(
      (s) => s.status === 'SKIPPED' && !isBranchInactive(s.error),
    );
    if (anyFailed || anyWaiting || anyPending) return;

    let nextStatus: 'SUCCEEDED' | 'SKIPPED' | 'FAILED' = anySkipped ? 'SKIPPED' : 'SUCCEEDED';
    if (nextStatus === 'SUCCEEDED' && source?.transferMode === 'MOVE_TO_CLOUD') {
      // Verify-Before-Delete: квитанции ВСЕХ активированных Destination этого rootItemId
      const activated = refreshedSteps.filter(
        (s) =>
          s.status === 'SUCCEEDED' &&
          nodeByKey.get(s.nodeKey)?.nodeDefinition.kind === 'DESTINATION',
      );
      const verdict = checkMoveReceipts(
        activated.map((s) => ({
          nodeKey: s.nodeKey,
          receipts: deliveredReceipts(outputs.get(s.nodeKey)),
        })),
        source.contentSha256,
      );
      if (verdict.ok) {
        await this.deleteMovedSource({
          tenantId,
          runId,
          itemKey: item.itemKey,
          source,
          receipts: verdict.receipts,
        });
      } else {
        nextStatus = 'FAILED';
        await this.keepMovedSource({ tenantId, runId, itemKey: item.itemKey, source, verdict });
        await this.raiseAlert({
          tenantId,
          runId,
          routineId,
          item,
          stepId: source.stepId ?? refreshedSteps[0]?.id ?? '',
          nodeKey: source.nodeKey,
          title: `MOVE_TO_CLOUD: оригинал сохранён`,
          errorBody: verdict.error,
          origin,
          actions: ['skip_step', 'abort_run'],
          failStep: false,
          attempt: 1,
        });
      }
    }
    if (nextStatus !== 'FAILED') {
      await this.prisma.workflowRunItem.update({
        where: { id: item.id },
        data: { status: nextStatus },
      });
    }
    if (source?.dedupKey) {
      if (nextStatus === 'SUCCEEDED') {
        await this.dedup.markDone(tenantId, origin.namespace, source.dedupKey);
      } else {
        await this.dedup.markFailed(tenantId, origin.namespace, source.dedupKey);
      }
    }
  }

  private async loadSnapshotPorts(
    tenantId: string,
    runId: string,
    snapshotId: string,
  ): Promise<SnapshotPorts | null> {
    const snap = await this.prisma.executionSnapshot.findFirst({
      where: { id: snapshotId, tenantId, workflowRunId: runId },
    });
    if (!snap) return null;
    const unpacked = unpackSnapshot(snap.payload);
    if (!unpacked) {
      throw new ElsyncError('RUN_SNAPSHOT_INVALID', 'Снапшот шага не читается', { snapshotId });
    }
    return unpacked.ports;
  }

  private async saveSnapshot(
    tenantId: string,
    runId: string,
    ports: SnapshotPorts,
    id: string = randomUUID(),
  ): Promise<string> {
    await this.prisma.executionSnapshot.upsert({
      where: { id },
      create: {
        id,
        tenantId,
        workflowRunId: runId,
        payload: packSnapshot(ports) as unknown as Prisma.InputJsonValue,
      },
      update: {},
    });
    return id;
  }

  private async executeStepWithRetries(params: {
    tenantId: string;
    runId: string;
    routineId: string;
    item: { id: string; itemKey: string; label: string };
    stepId: string;
    node: DagNode;
    input: SnapshotPorts;
    /** `full_history`: все items прохода по itemId (предки — по `meta.lineage`). */
    history: Map<string, INodeExecutionData> | null;
    origin: OriginContext;
    ctx: ElementContext;
    signal: AbortSignal;
    dedupKey: string | undefined;
    /** `MOVE_TO_CLOUD`: доставка без сверенной квитанции (SHA-256 оригинала) — сбой шага. */
    moveToCloud: { sourceSha256: string | undefined } | undefined;
  }): Promise<{ ok: true; output: SnapshotPorts } | { ok: false }> {
    const { tenantId, runId, routineId, item, stepId, node, origin, signal } = params;
    const delays = parseRetryDelaysMs();
    const maxAttempts = Math.max(1, Number(process.env['ENGINE_MAX_ATTEMPTS'] ?? 3) || 3);
    const startedAt = new Date();
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal.aborted) return { ok: false };

      await this.prisma.workflowRunStep.update({
        where: { id: stepId },
        data: { status: 'RUNNING', attempt, startedAt },
      });
      this.realtime.publish(
        tenantId,
        'workflow.run.step.updated',
        {
          workflowRunId: runId,
          stepId,
          nodeId: node.nodeKey,
          itemKey: item.itemKey,
          rootItemId: item.id,
          status: 'RUNNING',
          attempt,
        },
        { runId },
      );

      try {
        const output = await this.runNode(params);
        const outputSnapshotId = await this.saveSnapshot(tenantId, runId, output);
        const finishedAt = new Date();
        await this.prisma.workflowRunStep.update({
          where: { id: stepId },
          data: {
            status: 'SUCCEEDED',
            outputSnapshotId,
            error: Prisma.DbNull,
            finishedAt,
            durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
          },
        });
        this.realtime.publish(
          tenantId,
          'workflow.run.step.updated',
          {
            workflowRunId: runId,
            stepId,
            nodeId: node.nodeKey,
            itemKey: item.itemKey,
            rootItemId: item.id,
            status: 'SUCCEEDED',
            attempt,
            ports: outputPortCounts(output, node.ports.outputs),
          },
          { runId },
        );
        return { ok: true, output };
      } catch (error) {
        lastError = error;
        if (attempt < maxAttempts && !signal.aborted) {
          const delayMs = delays[attempt - 1] ?? delays[delays.length - 1] ?? 2000;
          await sleepWithAbort(delayMs, signal);
        }
      }
    }

    // Все попытки исчерпаны → PAUSED_ALERT + Alert (§4.4)
    if (params.dedupKey) {
      await this.dedup.markFailed(tenantId, origin.namespace, params.dedupKey);
    }
    await this.raiseAlert({
      tenantId,
      runId,
      routineId,
      item,
      stepId,
      nodeKey: node.nodeKey,
      title: `Ошибка шага ${node.nodeDefinition.key}`,
      errorBody: toErrorBody(lastError),
      origin,
      actions: ['retry', 'skip_step', 'abort_run'],
      failStep: true,
      startedAt,
      attempt: maxAttempts,
    });
    return { ok: false };
  }

  /** Одна попытка узла: батч входа по портам → батч выхода по портам. */
  private async runNode(params: {
    node: DagNode;
    input: SnapshotPorts;
    history: Map<string, INodeExecutionData> | null;
    ctx: ElementContext;
    moveToCloud: { sourceSha256: string | undefined } | undefined;
  }): Promise<SnapshotPorts> {
    const { node, input, history, ctx } = params;
    const def = node.nodeDefinition;
    const handler = this.registry.getHandler(def.key, def.version);
    if (!handler) {
      throw new ElsyncError(
        'ELEMENT_HANDLER_MISSING',
        `Обработчик элемента ${def.key}@${def.version} не подключён`,
      );
    }
    const producing = {
      nodeKey: node.nodeKey,
      definitionKey: def.key,
      definitionVersion: def.version,
    };
    const ordered = orderedInput(input, node.ports.inputs);
    const legacyInput = (it: INodeExecutionData): NodeInput => ({
      current: toLegacyPayload(it),
      ...(history && {
        history: lineageHistory(it, history).map((h) => toLegacyPayload(h)),
      }),
    });

    if (def.kind === 'ACTION') {
      if (isActionHandlerV3(handler)) {
        const out = await handler.execute(ordered, ctx);
        return nodeOutputToPorts(out, node.ports.outputs, ordered, producing);
      }
      // V2-манипулятор: поштучно через toLegacyPayload; выход — на первый выходной порт
      const adapter = WorkflowActionAdapter.wrap(
        { key: def.key, version: def.version, outputKinds: def.outputKinds as PayloadKind[] },
        handler as UnifiedManipulatorHandler,
      );
      const produced: INodeExecutionData[] = [];
      for (const [portIndex, batch] of ordered.entries()) {
        for (const [index, it] of batch.entries()) {
          const raw = await adapter.process(legacyInput(it), ctx);
          const list = Array.isArray(raw) ? raw : [raw];
          if (list.length === 0) {
            throw new ElsyncError('ELEMENT_OUTPUT_INVALID', 'Манипулятор не вернул payload');
          }
          for (const candidate of list) {
            produced.push(
              legacyOutputItem(PipelineDataPayloadSchema.parse(candidate), it, {
                item: index,
                input: portIndex,
              }),
            );
          }
        }
      }
      return { [node.ports.outputs[0] ?? MAIN_PORT]: produced };
    }

    if (def.kind === 'DESTINATION') {
      const delivered: INodeExecutionData[] = [];
      for (const [index, it] of snapshotItems(input).entries()) {
        const kind = it.meta?.kind ?? 'json';
        if (node.preserveIncomingKind && !def.inputKinds.includes(kind)) {
          throw new ElsyncError(
            'RECEIVER_KIND_MISMATCH',
            `Приёмник ${def.key} не поддерживает вид ${kind}`,
          );
        }
        const result = await (handler as ReceiverHandler).deliver(legacyInput(it), ctx);
        const receipt = params.moveToCloud
          ? requireMatchingReceipt(result, def.key, params.moveToCloud.sourceSha256)
          : result.receipt;
        delivered.push({
          json: {
            ...(result.deliveredRef !== undefined && { deliveredRef: result.deliveredRef }),
            ...(receipt && { receipt }),
          },
          pairedItem: { item: index },
          ...(it.meta && { meta: it.meta }),
        });
      }
      return { [DELIVERED_PORT]: delivered };
    }

    throw new ElsyncError(
      'ELEMENT_KIND_INVALID',
      `Узел ${def.key} (${def.kind}) нельзя исполнить шагом`,
    );
  }

  /** Шаг (или итог item) упал → `PAUSED_ALERT` + Alert с device/account (§4.4). */
  private async raiseAlert(params: {
    tenantId: string;
    runId: string;
    routineId: string;
    item: { id: string; itemKey: string; label: string };
    stepId: string;
    nodeKey: string;
    title: string;
    errorBody: ErrorBody;
    origin: OriginContext;
    actions: Array<'retry' | 'skip_step' | 'abort_run'>;
    /** `true` — шаг помечается FAILED; `false` — шаг уже SUCCEEDED (сбой итога item). */
    failStep: boolean;
    startedAt?: Date;
    attempt: number;
  }): Promise<void> {
    const { tenantId, runId, routineId, item, stepId, nodeKey, errorBody, origin, actions } =
      params;
    const finishedAt = new Date();
    const deviceLabel = origin.deviceId ?? '—';
    const accountLabel = origin.accountId ?? '—';
    const alertMessage = `Устройство: ${deviceLabel} · Аккаунт: ${accountLabel} · Элемент: ${item.label} — ${errorBody.message}`;

    const alertRow = await this.prisma.$transaction(async (tx) => {
      if (params.failStep) {
        await tx.workflowRunStep.update({
          where: { id: stepId },
          data: {
            status: 'FAILED',
            error: errorBody as unknown as Prisma.InputJsonValue,
            finishedAt,
            ...(params.startedAt && {
              durationMs: Math.max(0, finishedAt.getTime() - params.startedAt.getTime()),
            }),
          },
        });
      }
      await tx.workflowRunItem.update({
        where: { id: item.id },
        data: { status: 'FAILED' },
      });
      await tx.workflowRun.updateMany({
        where: { id: runId, status: { in: ['RUNNING', 'AWAITING_CONFIRM'] } },
        data: { status: 'PAUSED_ALERT' },
      });
      return tx.alert.create({
        data: {
          tenantId,
          workflowRunId: runId,
          stepId,
          workflowId: routineId,
          severity: 'error',
          title: params.title,
          message: alertMessage,
          deviceId: origin.deviceId ?? null,
          accountId: origin.accountId ?? null,
          actions,
          allowFreeText: true,
          status: 'OPEN',
          channels: ['ui'],
        },
      });
    });

    await this.computeAndSyncProgress(tenantId, runId);
    if (params.failStep) {
      this.realtime.publish(
        tenantId,
        'workflow.run.step.updated',
        {
          workflowRunId: runId,
          stepId,
          nodeId: nodeKey,
          itemKey: item.itemKey,
          rootItemId: item.id,
          status: 'FAILED',
          attempt: params.attempt,
          error: errorBody,
        },
        { runId },
      );
    }
    this.realtime.publish(tenantId, 'alert.created', {
      id: alertRow.id,
      runId,
      stepId,
      routineId,
      origin,
      severity: 'error',
      title: alertRow.title,
      message: alertRow.message,
      actions,
      allowFreeText: true,
      status: 'OPEN',
      channels: ['ui'],
    });
  }

  /**
   * Финал `MOVE_TO_CLOUD` (§5.4): все активированные Destination item сверили копии с SHA-256
   * оригинала; остаётся убедиться, что оригинал не менялся, удалить его и записать квитанции в
   * аудит (`delivery.move_to_cloud`). Отказ удалять — не ошибка запуска, но и не тишина.
   */
  private async deleteMovedSource(params: {
    tenantId: string;
    runId: string;
    itemKey: string;
    source: SourceInfo;
    receipts: TransferReceipt[];
  }): Promise<void> {
    const { tenantId, runId, itemKey, source, receipts } = params;
    const currentSha256 =
      typeof source.sourcePath === 'string'
        ? await readFile(source.sourcePath).then(sha256Hex, () => null)
        : null;
    const decision = decideLocalDelete({
      sourcePath: source.sourcePath,
      contentSha256: source.contentSha256,
      currentSha256,
    });
    if (decision.action === 'delete') {
      await unlink(decision.sourcePath);
    } else {
      this.logger.warn(`MOVE_TO_CLOUD: оригинал item ${itemKey} оставлен — ${decision.reason}`);
    }
    await this.audit.record({
      tenantId,
      // Запуск сценария — от имени владельца (единственный пользователь; журнал требует актора).
      actor: { userId: LOCAL_OWNER_USER_ID },
      action: decision.action === 'delete' ? 'delivery.move_to_cloud' : 'delivery.kept',
      target: `run:${runId}`,
      details: {
        itemKey,
        contentSha256: source.contentSha256,
        receipts,
        ...(decision.action === 'keep' && { reason: decision.reason }),
      },
    });
  }

  private async keepMovedSource(params: {
    tenantId: string;
    runId: string;
    itemKey: string;
    source: SourceInfo;
    verdict: Extract<MoveReceiptsVerdict, { ok: false }>;
  }): Promise<void> {
    const { tenantId, runId, itemKey, source, verdict } = params;
    this.logger.warn(`MOVE_TO_CLOUD: оригинал item ${itemKey} оставлен — ${verdict.error.code}`);
    await this.audit.record({
      tenantId,
      actor: { userId: LOCAL_OWNER_USER_ID },
      action: 'delivery.kept',
      target: `run:${runId}`,
      details: {
        itemKey,
        contentSha256: source.contentSha256,
        reason: verdict.error.code,
        receipts: verdict.receipts,
      },
    });
  }

  private async finalizePass(
    tenantId: string,
    runId: string,
    routineId: string,
    target: 'MAIN' | 'PREVIEW',
    aborted: boolean,
  ): Promise<void> {
    const progress = await this.computeAndSyncProgress(tenantId, runId);
    this.realtime.publish(tenantId, 'workflow.run.progress', progress, {
      workflowId: routineId,
      runId,
    });

    const [openAlerts, awaitingSteps, skippedCount, runRow] = await Promise.all([
      this.prisma.alert.count({ where: { tenantId, workflowRunId: runId, status: 'OPEN' } }),
      this.prisma.workflowRunStep.count({
        where: { tenantId, workflowRunId: runId, status: 'AWAITING_CONFIRM' },
      }),
      this.prisma.workflowRunItem.count({
        where: { tenantId, workflowRunId: runId, status: 'SKIPPED' },
      }),
      this.prisma.workflowRun.findUnique({ where: { id: runId }, select: { status: true } }),
    ]);

    if (runRow?.status === 'QUEUED' && !aborted) {
      // Во время прохода пришло подтверждение шага / retry алерта — запуск уже ждёт следующего прохода
      return;
    }

    if (runRow?.status === 'ABORTED' || aborted) {
      await this.prisma.workflowRun.update({
        where: { id: runId },
        data: { status: 'ABORTED', finishedAt: new Date() },
      });
      this.realtime.publish(
        tenantId,
        'workflow.run.finished',
        { workflowRunId: runId, workflowId: routineId, status: 'ABORTED', target },
        { workflowId: routineId, runId },
      );
      return;
    }

    // Условные записи: только пока запуск активен. QUEUED (параллельное подтверждение/retry) и
    // итог, записанный параллельным решением алерта (skip_step → PARTIAL), не перетираются:
    // счётчики выше прочитаны до этого решения и могли устареть.
    const notRequeued = {
      id: runId,
      status: { in: ['RUNNING' as const, 'AWAITING_CONFIRM' as const, 'PAUSED_ALERT' as const] },
    };

    if (openAlerts > 0) {
      await this.prisma.workflowRun.updateMany({
        where: notRequeued,
        data: { status: 'PAUSED_ALERT' },
      });
      return;
    }

    if (awaitingSteps > 0) {
      await this.prisma.workflowRun.updateMany({
        where: notRequeued,
        data: { status: 'AWAITING_CONFIRM' },
      });
      return;
    }

    const finalStatus: RunStatus =
      skippedCount > 0 ? 'PARTIAL' : progress.itemsFailed > 0 ? 'FAILED' : 'SUCCEEDED';

    const { count: finalized } = await this.prisma.workflowRun.updateMany({
      where: notRequeued,
      data: { status: finalStatus, finishedAt: new Date() },
    });
    if (finalized === 0) return;
    const finalProgress = await this.computeAndSyncProgress(tenantId, runId);
    this.realtime.publish(tenantId, 'workflow.run.progress', finalProgress, {
      workflowId: routineId,
      runId,
    });
    this.realtime.publish(
      tenantId,
      'workflow.run.finished',
      { workflowRunId: runId, workflowId: routineId, status: finalStatus, target },
      { workflowId: routineId, runId },
    );
  }

  async computeAndSyncProgress(tenantId: string, runId: string): Promise<WorkflowRunProgress> {
    const [run, items, steps] = await Promise.all([
      this.prisma.workflowRun.findFirstOrThrow({ where: { id: runId, tenantId } }),
      this.prisma.workflowRunItem.findMany({
        where: { workflowRunId: runId, tenantId },
        select: { status: true },
      }),
      this.prisma.workflowRunStep.findMany({
        where: { workflowRunId: runId, tenantId },
        select: { nodeKey: true, status: true },
      }),
    ]);

    let itemsDone = 0;
    let itemsFailed = 0;
    let itemsSkipped = 0;
    for (const item of items) {
      if (item.status === 'SUCCEEDED') itemsDone++;
      else if (item.status === 'FAILED') itemsFailed++;
      else if (item.status === 'SKIPPED') itemsSkipped++;
    }

    const perNode: Record<string, { done: number; failed: number }> = {};
    for (const step of steps) {
      const bucket = (perNode[step.nodeKey] ??= { done: 0, failed: 0 });
      if (step.status === 'SUCCEEDED') bucket.done++;
      else if (step.status === 'FAILED') bucket.failed++;
    }

    await this.prisma.workflowRun.update({
      where: { id: runId },
      data: { itemsDone, itemsFailed, itemsSkipped },
    });

    return WorkflowRunProgressSchema.parse({
      workflowRunId: runId,
      status: run.status,
      itemsTotal: run.itemsTotal,
      itemsDone,
      itemsFailed,
      perNode,
    });
  }

  private async failRunConfig(
    tenantId: string,
    runId: string,
    routineId: string,
    target: 'MAIN' | 'PREVIEW',
    message: string,
  ): Promise<void> {
    await this.prisma.workflowRun.update({
      where: { id: runId },
      data: {
        status: 'FAILED',
        finishedAt: new Date(),
        error: { code: 'RUN_CONFIG_INVALID', message } as Prisma.InputJsonValue,
      },
    });
    this.realtime.publish(
      tenantId,
      'workflow.run.finished',
      { workflowRunId: runId, workflowId: routineId, status: 'FAILED', target },
      { workflowId: routineId, runId },
    );
  }

  /**
   * step_confirm (§4.3): `run` — шаг подтверждён, выполняем; `pause` — ставим на подтверждение;
   * `defer` — подтверждения этого узла уже ждёт другой item, этот ждёт решения (одна карточка на узел).
   * `first_item`: узел подтверждается один раз за запуск — решением `continue` по любому его шагу
   * (или уже успешным шагом); остальные items проходят узел без остановки.
   */
  private async shouldPauseForConfirm(
    tenantId: string,
    runId: string,
    stepId: string,
    nodeKey: string,
    confirmScope: 'first_item' | 'every_item',
  ): Promise<'run' | 'pause' | 'defer'> {
    const confirmedThisStep = await this.prisma.auditLog.findFirst({
      where: { tenantId, action: 'run.step.confirm', target: `step:${stepId}` },
      select: { id: true },
    });
    if (confirmedThisStep) return 'run';

    const nodeSteps = await this.prisma.workflowRunStep.findMany({
      where: { tenantId, workflowRunId: runId, nodeKey },
      select: { id: true, status: true },
    });

    if (confirmScope === 'first_item') {
      if (nodeSteps.some((s) => s.status === 'SUCCEEDED')) return 'run';
      const nodeApproved = await this.prisma.auditLog.findFirst({
        where: {
          tenantId,
          action: 'run.step.confirm',
          target: { in: nodeSteps.map((s) => `step:${s.id}`) },
          details: { path: ['decision'], equals: 'continue' },
        },
        select: { id: true },
      });
      if (nodeApproved) return 'run';
    }

    const otherAwaiting = nodeSteps.some((s) => s.id !== stepId && s.status === 'AWAITING_CONFIRM');
    return otherAwaiting ? 'defer' : 'pause';
  }

  private async loadConfirmScope(tenantId: string): Promise<'first_item' | 'every_item'> {
    const def = await this.prisma.settingDefinition.findUnique({
      where: { tenantId_key: { tenantId, key: 'engine.confirmScope' } },
      include: { value: true },
    });
    return def?.value?.value === 'every_item' ? 'every_item' : 'first_item';
  }

  private buildContext(
    tenantId: string,
    runId: string,
    routineId: string,
    node: {
      nodeKey: string;
      config: unknown;
      contextMode: 'result_only' | 'full_history';
      preserveIncomingKind: boolean;
      nodeDefinition: { key: string };
    },
    origin: OriginContext,
    signal: AbortSignal,
  ): ElementContext {
    return {
      origin,
      invocation: 'graph',
      node: {
        id: node.nodeKey,
        routineId,
        config: node.config,
        contextMode: node.contextMode,
        preserveIncomingKind: node.preserveIncomingKind,
      },
      secrets: {
        get: (ref: string) => {
          const secretId = ref.startsWith('secret://') ? ref.slice('secret://'.length) : ref;
          return this.secrets.reveal(tenantId, secretId);
        },
      },
      artifacts: {
        write: (name, data, mime) => this.artifacts.write(runId, randomUUID(), name, data, mime),
        read: (ref) => this.artifacts.read(ref),
      },
      ledger: {
        expectWrite: (absPathOrRemoteId, sha256) =>
          this.writeLedger.expectWrite(tenantId, absPathOrRemoteId, sha256),
      },
      llm: createScopedLlmGateway({
        prisma: this.prisma,
        tenantId,
        runId,
        routineId,
        nodeKey: node.nodeKey,
        delegate: this.llmDelegate,
      }),
      progress: () => {},
      log: createScopedLogger(this.logger, `[run:${runId.slice(0, 8)}:${node.nodeDefinition.key}]`),
      signal,
    };
  }
}

function topologicalSortKeys(nodeKeys: string[], outgoingByKey: Map<string, string[]>): string[] {
  const inDeg = new Map<string, number>();
  for (const k of nodeKeys) inDeg.set(k, 0);
  for (const targets of outgoingByKey.values()) {
    for (const t of targets) inDeg.set(t, (inDeg.get(t) ?? 0) + 1);
  }
  const queue = nodeKeys.filter((k) => (inDeg.get(k) ?? 0) === 0);
  const result: string[] = [];
  for (let k = queue.shift(); k !== undefined; k = queue.shift()) {
    result.push(k);
    for (const next of outgoingByKey.get(k) ?? []) {
      const deg = (inDeg.get(next) ?? 0) - 1;
      inDeg.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }
  return result;
}

function collectReachableDownstream(
  sourceKey: string,
  topoKeys: string[],
  outgoingByKey: Map<string, string[]>,
): string[] {
  const reachable = new Set<string>();
  const queue = [...(outgoingByKey.get(sourceKey) ?? [])];
  for (let curr = queue.shift(); curr !== undefined; curr = queue.shift()) {
    if (reachable.has(curr)) continue;
    reachable.add(curr);
    for (const next of outgoingByKey.get(curr) ?? []) queue.push(next);
  }
  return topoKeys.filter((k) => reachable.has(k));
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const item = items[idx++];
      if (item !== undefined) await fn(item);
    }
  });
  await Promise.all(workers);
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
