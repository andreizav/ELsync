import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  routineNamespace,
  type OriginContext,
  type PipelineDataPayload,
  type TriggerType,
  triggerTypeToV3,
} from '@elsync/shared';
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_SERVER_DEVICE_ID } from '../database/seed-database.js';
import { ArtifactsService } from '../nodes/artifacts.service.js';
import type { ElementContext, SourceHandler } from '../nodes/node-handler.js';
import {
  LLM_GATEWAY,
  createScopedLlmGateway,
  createScopedLogger,
} from '../nodes/node-invoker.service.js';
import type { LlmGateway } from '../nodes/node-handler.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';
import { RunsQueueService, computeRunPriority } from '../engine/runs-queue.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { isMainRole } from '../app/process-role.js';
import { RedisService } from '../redis/redis.service.js';
import { WorkflowsService } from '../workflows/workflows.service.js';
import { routineDisabledError } from '../workflows/workflow-errors.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { DedupService } from './dedup.service.js';
import { TriggerBatchService } from './trigger-batch.service.js';
import { WriteLedgerService } from './write-ledger.service.js';

export const DRIVE_CHANGES_CLIENT = Symbol('DRIVE_CHANGES_CLIENT');

export interface DriveChangeItem {
  fileId: string;
  name: string;
  sha256?: string;
  removed?: boolean;
  parents?: string[];
  appProperties?: Record<string, string>;
}

export interface DriveChangesClient {
  getStartPageToken(tenantId: string, accountId: string): Promise<string>;
  listChanges(
    tenantId: string,
    accountId: string,
    pageToken: string,
  ): Promise<{ nextPageToken: string; changes: DriveChangeItem[] }>;
}

interface ActiveWatchHandle {
  triggerId: string;
  routineId: string;
  tenantId: string;
  stop: () => Promise<void>;
  abortController: AbortController;
  pendingPaths: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ActivePollHandle {
  triggerId: string;
  timer: ReturnType<typeof setInterval>;
}

interface CronJobData {
  tenantId: string;
  routineId: string;
  triggerId: string;
}

const TRIGGERS_QUEUE_NAME = 'triggers-maintenance';

/**
 * Управление активными триггерами опубликованных рутин (§5.1):
 * - `FILE_WATCH` (Chokidar + awaitWriteFinish + debounce-батч);
 * - `CRON` (BullMQ repeatable job);
 * - `DRIVE_CHANGES` (polling-каркас с инъектируемым `DRIVE_CHANGES_CLIENT`).
 */
@Injectable()
export class TriggersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TriggersService.name);
  private readonly mainRole = isMainRole();
  private readonly prefix = process.env['BULLMQ_PREFIX']?.trim() || 'elsync';
  private readonly watchesByRoutine = new Map<string, ActiveWatchHandle[]>();
  private readonly pollsByRoutine = new Map<string, ActivePollHandle[]>();
  private readonly cronKeysByRoutine = new Map<string, string[]>();
  private cronQueue: Queue<CronJobData> | null = null;
  private cronWorker: Worker<CronJobData> | null = null;
  private queueConn: Redis | null = null;
  private workerConn: Redis | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly registry: NodeRegistry,
    private readonly routines: WorkflowsService,
    private readonly runsQueue: RunsQueueService,
    private readonly dedup: DedupService,
    private readonly writeLedger: WriteLedgerService,
    private readonly batchStore: TriggerBatchService,
    private readonly secrets: SecretsService,
    private readonly artifacts: ArtifactsService,
    private readonly realtime: RealtimeService,
    @Optional() @Inject(LLM_GATEWAY) private readonly llmDelegate?: LlmGateway,
    @Optional() @Inject(DRIVE_CHANGES_CLIENT) private readonly driveClient?: DriveChangesClient,
  ) {}

  async onModuleInit(): Promise<void> {
    // Слушатели триггеров — только main/all (V3-12): воркер их не держит.
    if (process.env['ELSYNC_MODE'] === 'preview' || !this.mainRole) return;

    this.routines.onRoutineLifecycleChanged((tenantId, routineId) =>
      this.syncRoutineTriggers(tenantId, routineId),
    );

    if (this.redis.isConfigured) {
      const qConn = this.redis.createConnection();
      const wConn = this.redis.createConnection();
      if (qConn && wConn) {
        await Promise.all([qConn.connect(), wConn.connect()]);
        this.queueConn = qConn;
        this.workerConn = wConn;
        this.cronQueue = new Queue<CronJobData>(TRIGGERS_QUEUE_NAME, {
          connection: qConn,
          prefix: this.prefix,
        });
        this.cronWorker = new Worker<CronJobData>(
          TRIGGERS_QUEUE_NAME,
          async (job: Job<CronJobData>) => {
            await this.createAndDispatchRun(
              job.data.tenantId,
              job.data.routineId,
              job.data.triggerId,
              'CRON',
            );
          },
          { connection: wConn, prefix: this.prefix, concurrency: 2 },
        );
        this.cronWorker.on('error', (err) => {
          this.logger.warn(`Triggers cron worker error: ${describeError(err)}`);
        });
      }
      await this.syncAllPublished();
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const routineId of [...this.watchesByRoutine.keys()]) {
      await this.stopRoutineWatches(routineId);
    }
    for (const routineId of [...this.pollsByRoutine.keys()]) {
      this.stopRoutinePolls(routineId);
    }
    if (this.cronWorker) {
      await this.cronWorker.close().catch(() => {});
      this.cronWorker = null;
    }
    if (this.cronQueue) {
      await this.cronQueue.close().catch(() => {});
      this.cronQueue = null;
    }
    if (this.workerConn) {
      this.workerConn.disconnect(false);
      this.workerConn = null;
    }
    if (this.queueConn) {
      this.queueConn.disconnect(false);
      this.queueConn = null;
    }
  }

  async syncAllPublished(): Promise<void> {
    const published = await this.prisma.workflow.findMany({
      where: { status: 'PUBLISHED', publishedVersionId: { not: null } },
      select: { tenantId: true, id: true },
    });
    for (const r of published) {
      await this.syncRoutineTriggers(r.tenantId, r.id);
    }
  }

  async syncRoutineTriggers(tenantId: string, routineId: string): Promise<void> {
    await this.stopRoutineWatches(routineId);
    this.stopRoutinePolls(routineId);
    await this.removeRoutineCronJobs(routineId);

    const routine = await this.prisma.workflow.findFirst({
      where: { id: routineId, tenantId },
    });
    // Выключенная рутина (U03): триггеры остановлены выше и заново не регистрируются.
    if (
      !routine ||
      !routine.enabled ||
      routine.status !== 'PUBLISHED' ||
      !routine.publishedVersionId
    ) {
      return;
    }

    const version = await this.prisma.workflowVersion.findFirst({
      where: { id: routine.publishedVersionId, tenantId },
      include: {
        triggers: { where: { enabled: true } },
        nodeInstances: { include: { nodeDefinition: true } },
      },
    });
    if (!version) return;

    const nodeByKey = new Map(version.nodeInstances.map((n) => [n.nodeKey, n]));

    for (const trigger of version.triggers) {
      if (trigger.type === 'FILE_WATCH' && trigger.sourceNodeKey) {
        const srcNode = nodeByKey.get(trigger.sourceNodeKey);
        if (!srcNode) continue;
        await this.startFileWatch(tenantId, routine.id, routine.priority, trigger, srcNode);
      } else if (trigger.type === 'SCHEDULE') {
        await this.registerCronTrigger(tenantId, routine.id, trigger);
      } else if (trigger.type === 'DRIVE_CHANGES' && trigger.sourceNodeKey) {
        const srcNode = nodeByKey.get(trigger.sourceNodeKey);
        if (!srcNode) continue;
        this.startDriveChangesPoll(tenantId, routine.id, routine.priority, trigger, srcNode);
      }
    }
  }

  private async startFileWatch(
    tenantId: string,
    routineId: string,
    routinePriority: number,
    trigger: { id: string; config: unknown },
    srcNode: {
      nodeKey: string;
      config: unknown;
      contextMode: 'result_only' | 'full_history';
      preserveIncomingKind: boolean;
      nodeDefinition: { key: string; version: string };
    },
  ): Promise<void> {
    const handler = this.registry.getHandler(
      srcNode.nodeDefinition.key,
      srcNode.nodeDefinition.version,
    ) as SourceHandler | undefined;
    if (!handler?.watch) return;

    const ac = new AbortController();
    const watchOrigin: OriginContext = {
      tenantId,
      namespace: routineNamespace(routineId),
      runId: randomUUID(),
      sourceType: 'file_watch',
      triggeredAt: new Date().toISOString(),
      deviceId: LOCAL_SERVER_DEVICE_ID,
    };

    const ctx: ElementContext = {
      origin: watchOrigin,
      invocation: 'graph',
      node: {
        id: srcNode.nodeKey,
        routineId,
        config: srcNode.config,
        contextMode: srcNode.contextMode,
        preserveIncomingKind: srcNode.preserveIncomingKind,
      },
      secrets: {
        get: (ref) =>
          this.secrets.reveal(tenantId, ref.startsWith('secret://') ? ref.slice(9) : ref),
      },
      artifacts: {
        write: (name, data, mime) =>
          this.artifacts.write(watchOrigin.runId, randomUUID(), name, data, mime),
        read: (ref) => this.artifacts.read(ref),
      },
      ledger: {
        expectWrite: (target, sha) => this.writeLedger.expectWrite(tenantId, target, sha),
      },
      llm: createScopedLlmGateway({
        prisma: this.prisma,
        tenantId,
        runId: watchOrigin.runId,
        routineId,
        nodeKey: srcNode.nodeKey,
        delegate: this.llmDelegate,
      }),
      progress: () => {},
      log: createScopedLogger(this.logger, `[watch:${routineId.slice(0, 8)}]`),
      signal: ac.signal,
    };

    const trigCfg = (trigger.config ?? {}) as { debounceMs?: number };
    const srcCfg = (srcNode.config ?? {}) as { debounceMs?: number };
    const debounceMs = Math.max(20, trigCfg.debounceMs ?? srcCfg.debounceMs ?? 5000);

    const handle: ActiveWatchHandle = {
      triggerId: trigger.id,
      routineId,
      tenantId,
      stop: async () => {},
      abortController: ac,
      pendingPaths: new Set(),
      timer: null,
    };

    const stopFn = await handler.watch(ctx, (payload: PipelineDataPayload) => {
      void this.onWatchPayload(handle, srcNode.nodeKey, debounceMs, routinePriority, payload);
    });
    handle.stop = stopFn;

    const list = this.watchesByRoutine.get(routineId) ?? [];
    list.push(handle);
    this.watchesByRoutine.set(routineId, list);
  }

  private async onWatchPayload(
    handle: ActiveWatchHandle,
    sourceNodeKey: string,
    debounceMs: number,
    routinePriority: number,
    payload: PipelineDataPayload,
  ): Promise<void> {
    const normalizedPathOrId = String(payload.meta['normalizedPathOrId'] ?? payload.itemKey);
    const contentSha256 = String(payload.meta['contentSha256'] ?? payload.files?.[0]?.sha256 ?? '');
    const sourcePath = String(payload.meta['sourcePath'] ?? '');
    if (!sourcePath) return;

    const dedupKey = this.dedup.computeDedupKey({
      normalizedPathOrId,
      contentSha256,
      routineId: handle.routineId,
      nodeKey: sourceNodeKey,
      runId: 'watch',
      reprocess: false,
    });

    if (
      await this.dedup.isAlreadyProcessed(
        handle.tenantId,
        routineNamespace(handle.routineId),
        dedupKey,
      )
    ) {
      return;
    }

    handle.pendingPaths.add(sourcePath);
    if (handle.timer) clearTimeout(handle.timer);
    handle.timer = setTimeout(() => {
      handle.timer = null;
      void this.flushWatchBatch(handle, routinePriority);
    }, debounceMs);
    handle.timer.unref();
  }

  private async flushWatchBatch(handle: ActiveWatchHandle, routinePriority: number): Promise<void> {
    const paths = [...handle.pendingPaths];
    handle.pendingPaths.clear();
    if (paths.length === 0) return;

    await this.prisma.triggerState.update({
      where: { id: handle.triggerId },
      data: {
        cursor: {
          lastTriggeredAt: new Date().toISOString(),
          lastBatchSize: paths.length,
        } as Prisma.InputJsonValue,
      },
    });

    // Если для рутины уже есть QUEUED-запуск того же триггера — добавляем items в него (§5.1)
    const existingQueued = await this.prisma.workflowRun.findFirst({
      where: {
        tenantId: handle.tenantId,
        workflowId: handle.routineId,
        triggerId: handle.triggerId,
        status: 'QUEUED',
      },
      orderBy: { queuedAt: 'asc' },
      select: { id: true },
    });

    if (existingQueued) {
      await this.batchStore.addPaths(existingQueued.id, paths);
      await this.runsQueue.dispatchRoutine(handle.tenantId, handle.routineId);
      return;
    }

    await this.createAndDispatchRun(
      handle.tenantId,
      handle.routineId,
      handle.triggerId,
      'FILE_WATCH',
      routinePriority,
      paths,
    );
  }

  private async registerCronTrigger(
    tenantId: string,
    routineId: string,
    trigger: { id: string; config: unknown },
  ): Promise<void> {
    if (!this.cronQueue) return;
    const cfg = (trigger.config ?? {}) as { expr?: string; tz?: string };
    if (!cfg.expr) return;
    const schedulerId = `cron:${trigger.id}`;
    await this.cronQueue.upsertJobScheduler(
      schedulerId,
      { pattern: cfg.expr, ...(cfg.tz && { tz: cfg.tz }) },
      { name: 'cron-run', data: { tenantId, routineId, triggerId: trigger.id } },
    );
    const list = this.cronKeysByRoutine.get(routineId) ?? [];
    list.push(schedulerId);
    this.cronKeysByRoutine.set(routineId, list);
  }

  private startDriveChangesPoll(
    tenantId: string,
    routineId: string,
    routinePriority: number,
    trigger: { id: string; config: unknown },
    srcNode: { config: unknown },
  ): void {
    if (!this.driveClient) return;
    const cfg = (trigger.config ?? {}) as { pollSec?: number };
    const srcCfg = (srcNode.config ?? {}) as { pollSec?: number };
    const pollMs = Math.max(1000, (cfg.pollSec ?? srcCfg.pollSec ?? 60) * 1000);
    const timer = setInterval(() => {
      void this.pollDriveChangesOnce(trigger.id, routinePriority);
    }, pollMs);
    timer.unref();
    const list = this.pollsByRoutine.get(routineId) ?? [];
    list.push({ triggerId: trigger.id, timer });
    this.pollsByRoutine.set(routineId, list);
  }

  /** Единоразовый опрос DRIVE_CHANGES (для таймера и интеграционных тестов с мок-клиентом). */
  async pollDriveChangesOnce(triggerId: string, routinePriority = 0): Promise<boolean> {
    if (!this.driveClient) return false;
    const trigger = await this.prisma.triggerState.findUnique({
      where: { id: triggerId },
      include: { workflow: true, workflowVersion: { include: { nodeInstances: true } } },
    });
    if (
      !trigger ||
      !trigger.enabled ||
      !trigger.workflow.enabled ||
      trigger.workflow.status !== 'PUBLISHED'
    ) {
      return false;
    }
    const srcNode = trigger.workflowVersion.nodeInstances.find(
      (n) => n.nodeKey === trigger.sourceNodeKey,
    );
    const srcCfg = (srcNode?.config ?? {}) as { accountId?: string; folderId?: string };
    const accountId = srcCfg.accountId ?? '';
    if (!accountId) return false;

    const cursor = (trigger.cursor ?? {}) as { startPageToken?: string };
    if (!cursor.startPageToken) {
      const token = await this.driveClient.getStartPageToken(trigger.tenantId, accountId);
      await this.prisma.triggerState.update({
        where: { id: triggerId },
        data: { cursor: { startPageToken: token } as Prisma.InputJsonValue },
      });
      return false;
    }

    const { nextPageToken, changes } = await this.driveClient.listChanges(
      trigger.tenantId,
      accountId,
      cursor.startPageToken,
    );
    await this.prisma.triggerState.update({
      where: { id: triggerId },
      data: { cursor: { startPageToken: nextPageToken } as Prisma.InputJsonValue },
    });

    const relevant: DriveChangeItem[] = [];
    for (const ch of changes) {
      if (ch.removed) continue;
      // Анти-петля Drive (§5.2): файлы, созданные elsync, помечены appProperties.elsyncRunId
      if (ch.appProperties?.['elsyncRunId']) continue;
      if (srcCfg.folderId && ch.parents && !ch.parents.includes(srcCfg.folderId)) continue;
      if (
        ch.sha256 &&
        (await this.writeLedger.consumeIfExpected(
          trigger.tenantId,
          `gdrive:${ch.fileId}`,
          ch.sha256,
        ))
      ) {
        continue;
      }
      relevant.push(ch);
    }

    if (relevant.length === 0) return false;
    await this.createAndDispatchRun(
      trigger.tenantId,
      trigger.workflowId,
      triggerId,
      'DRIVE_CHANGES',
      routinePriority,
    );
    return true;
  }

  async createAndDispatchRun(
    tenantId: string,
    routineId: string,
    triggerId: string,
    triggerType: TriggerType,
    routinePriority = 0,
    batchPaths?: readonly string[],
  ): Promise<string> {
    const routine = await this.prisma.workflow.findFirstOrThrow({
      where: { id: routineId, tenantId },
    });
    if (!routine.enabled) {
      throw routineDisabledError(routineId);
    }
    if (!routine.publishedVersionId) {
      throw new Error(`У рутины ${routineId} нет publishedVersionId`);
    }
    const runId = randomUUID();
    const origin: OriginContext = {
      tenantId,
      namespace: routineNamespace(routineId),
      runId,
      sourceType:
        triggerType === 'FILE_WATCH'
          ? 'file_watch'
          : triggerType === 'DRIVE_CHANGES'
            ? 'drive_changes'
            : 'cron',
      triggeredAt: new Date().toISOString(),
      deviceId: LOCAL_SERVER_DEVICE_ID,
    };

    await this.prisma.workflowRun.create({
      data: {
        id: runId,
        tenantId,
        workflowId: routineId,
        workflowVersionId: routine.publishedVersionId,
        status: 'QUEUED',
        target: 'MAIN',
        triggerType: triggerTypeToV3(triggerType),
        triggerId,
        priority: computeRunPriority(triggerType, routinePriority),
        origin: origin as unknown as Prisma.InputJsonValue,
      },
    });
    if (batchPaths && batchPaths.length > 0) {
      await this.batchStore.addPaths(runId, batchPaths);
    }

    this.realtime.publish(
      tenantId,
      'workflow.run.queued',
      { workflowRunId: runId, workflowId: routineId, status: 'QUEUED', target: 'MAIN' },
      { workflowId: routineId, runId },
    );
    await this.runsQueue.dispatchRoutine(tenantId, routineId);
    return runId;
  }

  private async stopRoutineWatches(routineId: string): Promise<void> {
    const handles = this.watchesByRoutine.get(routineId);
    if (!handles) return;
    this.watchesByRoutine.delete(routineId);
    for (const h of handles) {
      if (h.timer) clearTimeout(h.timer);
      h.abortController.abort();
      await h.stop().catch(() => {});
    }
  }

  private stopRoutinePolls(routineId: string): void {
    const polls = this.pollsByRoutine.get(routineId);
    if (!polls) return;
    this.pollsByRoutine.delete(routineId);
    for (const p of polls) clearInterval(p.timer);
  }

  private async removeRoutineCronJobs(routineId: string): Promise<void> {
    const keys = this.cronKeysByRoutine.get(routineId);
    if (!keys || !this.cronQueue) return;
    this.cronKeysByRoutine.delete(routineId);
    for (const key of keys) {
      await this.cronQueue.removeJobScheduler(key).catch(() => {});
    }
  }
}
