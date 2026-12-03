import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  forwardRef,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { TriggerType } from '@elsync/shared';
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { ProcessHeartbeatService } from '../app/process-heartbeat.service.js';
import { isWorkerRole } from '../app/process-role.js';
import { RedisService } from '../redis/redis.service.js';
import { RunExecutorService } from './run-executor.service.js';

/** Очередь исполнения сценариев (§2.1, V3-12; до V3-12 — `runs`). */
export const RUNS_QUEUE_NAME = 'workflow_runs';
/** Старое имя очереди: `RunRecoveryService` дренирует её при старте `main` (V3-12). */
export const LEGACY_RUNS_QUEUE_NAME = 'runs';

/** Маркер «запуск исполняется живым воркером» (TTL продлевается, пока идёт `execute`). */
export const RUN_ACTIVE_TTL_MS = 30_000;
const RUN_ACTIVE_REFRESH_MS = 10_000;
/** Graceful shutdown воркера: ждём активные шаги не дольше (§2.1). */
export const WORKER_SHUTDOWN_GRACE_MS = 60_000;

export function runActiveKey(prefix: string, runId: string): string {
  return `${prefix}:run-active:${runId}`;
}

export function previewRunsPrefix(jobId: string): string {
  return `preview:${jobId}`;
}

export const TRIGGER_BASE_PRIORITY: Record<TriggerType | 'alert_retry', number> = {
  MANUAL: 1,
  alert_retry: 2,
  FILE_WATCH: 5,
  DRIVE_CHANGES: 5,
  EVENT: 5,
  CRON: 10,
  CALENDAR: 10,
};

/** Приоритет запуска (меньше = важнее, §4.1). */
export function computeRunPriority(
  source: TriggerType | 'alert_retry',
  routinePriority: number,
): number {
  return Math.max(1, TRIGGER_BASE_PRIORITY[source] + routinePriority);
}

export interface RunJobData {
  runId: string;
  tenantId: string;
  routineId: string;
  previewJobId?: string | null;
}

/**
 * Очередь запусков BullMQ (`workflow_runs`) с приоритетами и контролем параллелизма на рутину (§4.1).
 * Ожидающие запуски хранятся в PostgreSQL (`QUEUED`) и ставятся в BullMQ только при наличии
 * свободного слота (`active < routine.concurrency`) в порядке `(priority ASC, queuedAt ASC)`,
 * чтобы `manual` (1) всегда обгонял `cron` (10).
 *
 * В режиме `ELSYNC_MODE=preview` потребляет только префикс `preview:<jobId>` (§10.5);
 * на основном сервере DEMO-запуски с активным превью маршрутизируются в `preview:<jobId>`.
 *
 * Queue Mode (V3-12): ставить задачи может любой процесс, а потребитель `workflow_runs`
 * поднимается только в ролях `worker`/`all` (и в превью) — `main` узлы сам не исполняет.
 */
@Injectable()
export class RunsQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RunsQueueService.name);
  private readonly previewModeJobId =
    process.env['ELSYNC_MODE']?.trim() === 'preview'
      ? process.env['PREVIEW_JOB_ID']?.trim() || null
      : null;
  private readonly prefix =
    process.env['BULLMQ_PREFIX']?.trim() ||
    (this.previewModeJobId ? previewRunsPrefix(this.previewModeJobId) : 'elsync');
  private readonly engineConcurrency = Math.max(
    1,
    Number(process.env['ENGINE_CONCURRENCY'] ?? 4) || 4,
  );
  private queue: Queue<RunJobData> | null = null;
  private worker: Worker<RunJobData> | null = null;
  private queueConn: Redis | null = null;
  private workerConn: Redis | null = null;
  private readonly previewQueues = new Map<string, Queue<RunJobData>>();
  private readonly localActiveRuns = new Set<string>();
  private readonly routineChains = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(forwardRef(() => RunExecutorService))
    private readonly executor: RunExecutorService,
    private readonly heartbeat: ProcessHeartbeatService,
  ) {
    this.heartbeat.setBusyProvider(() => this.localActiveRuns.size);
  }

  /** Процесс потребляет `workflow_runs` (роль `worker`/`all` или превью-инстанс). */
  readonly consumesRuns = this.previewModeJobId !== null || isWorkerRole();

  get activeRunCount(): number {
    return this.localActiveRuns.size;
  }

  get queuePrefix(): string {
    return this.prefix;
  }

  async onModuleInit(): Promise<void> {
    if (!this.redis.isConfigured) return;
    const qConn = this.redis.createConnection();
    const wConn = this.redis.createConnection();
    if (!qConn || !wConn) return;
    this.queueConn = qConn;
    this.workerConn = wConn;

    await Promise.all([qConn.connect(), wConn.connect()]);

    this.queue = new Queue<RunJobData>(RUNS_QUEUE_NAME, {
      connection: qConn,
      prefix: this.prefix,
      defaultJobOptions: {
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    });

    if (!this.consumesRuns) return;

    this.worker = new Worker<RunJobData>(
      RUNS_QUEUE_NAME,
      async (job: Job<RunJobData>) => {
        await this.processJob(job.data);
      },
      {
        connection: wConn,
        prefix: this.prefix,
        concurrency: this.engineConcurrency,
      },
    );

    this.worker.on('error', (error) => {
      this.logger.warn(`BullMQ worker error: ${describeError(error)}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    // Graceful shutdown (§2.1): перестать брать задачи → дождаться активных шагов ≤ 60 с →
    // закрыть очереди. Недоделанное вернёт RunRecoveryService в main.
    if (this.worker) {
      const worker = this.worker;
      this.worker = null;
      await closeWorkerGracefully(worker, this.shutdownGraceMs()).catch(() => {});
    }
    await Promise.allSettled([...this.routineChains.values()]);
    for (const previewQueue of this.previewQueues.values()) {
      await previewQueue.close().catch(() => {});
    }
    this.previewQueues.clear();
    if (this.queue) {
      await this.queue.close().catch(() => {});
      this.queue = null;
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

  isRunActiveLocally(runId: string): boolean {
    return this.localActiveRuns.has(runId);
  }

  /** Запуск исполняется в этом или другом процессе (маркер `run-active` в Redis). */
  async isRunActiveAnywhere(runId: string): Promise<boolean> {
    if (this.localActiveRuns.has(runId)) return true;
    const client = this.redis.getClient();
    if (!client) return false;
    const exists = await client.exists(runActiveKey(this.prefix, runId)).catch(() => 0);
    return exists > 0;
  }

  /**
   * Дренаж очереди `runs` до V3-12: задачи из неё снимаются (их `QUEUED`/`RUNNING`-запуски
   * переставит `RunRecoveryService` по БД), id убираются из множеств `dispatched`, после чего
   * пустая старая очередь удаляется. Возвращает число снятых задач.
   */
  async drainLegacyRunsQueue(): Promise<number> {
    const conn = this.queueConn;
    const client = this.redis.getClient();
    if (!conn || !client || this.previewModeJobId !== null) return 0;
    const legacy = new Queue<RunJobData>(LEGACY_RUNS_QUEUE_NAME, {
      connection: conn,
      prefix: this.prefix,
    });
    try {
      const jobs = await legacy.getJobs(['waiting', 'prioritized', 'delayed', 'wait']);
      for (const job of jobs) {
        await client.srem(`${this.prefix}:dispatched:${job.data.routineId}`, job.data.runId);
        await job.remove().catch(() => undefined);
      }
      const counts = await legacy.getJobCounts('active', 'waiting', 'prioritized', 'delayed');
      const pending = Object.values(counts).reduce((sum, n) => sum + n, 0);
      if (pending === 0) {
        await legacy.obliterate({ force: true }).catch(() => undefined);
      } else {
        this.logger.warn(
          `Старая очередь ${LEGACY_RUNS_QUEUE_NAME} не пуста (${pending}) — оставлена`,
        );
      }
      return jobs.length;
    } finally {
      await legacy.close().catch(() => undefined);
    }
  }

  private shutdownGraceMs(): number {
    const raw = Number(process.env['ELSYNC_WORKER_SHUTDOWN_GRACE_MS']);
    return Number.isFinite(raw) && raw >= 0 ? raw : WORKER_SHUTDOWN_GRACE_MS;
  }

  /**
   * Ставит в BullMQ следующие по приоритету `QUEUED`-запуски рутины в пределах `routine.concurrency`.
   * Если передан `previewJobId`, запуск отправляется в очередь превью (`preview:<jobId>:runs`).
   */
  async dispatchRoutine(
    tenantId: string,
    routineId: string,
    previewJobId: string | null = null,
  ): Promise<void> {
    if (!this.queue || !this.redis.isConfigured) {
      throw new ElsyncError(
        'QUEUE_UNAVAILABLE',
        'Очередь BullMQ недоступна (REDIS_URL не настроен)',
        undefined,
        { status: 503 },
      );
    }

    const effectivePreviewJobId = this.previewModeJobId ?? previewJobId;
    const chainKey = `${routineId}:${effectivePreviewJobId ?? 'main'}`;
    const prev = this.routineChains.get(chainKey) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.dispatchRoutineSerialized(tenantId, routineId, effectivePreviewJobId));
    this.routineChains.set(chainKey, next);
    await next;
  }

  private getTargetQueue(effectivePreviewJobId: string | null): {
    queue: Queue<RunJobData> | null;
    prefix: string;
  } {
    if (this.previewModeJobId !== null || effectivePreviewJobId === null) {
      return { queue: this.queue, prefix: this.prefix };
    }
    const prefix = previewRunsPrefix(effectivePreviewJobId);
    let previewQueue = this.previewQueues.get(prefix);
    if (!previewQueue && this.queueConn) {
      previewQueue = new Queue<RunJobData>(RUNS_QUEUE_NAME, {
        connection: this.queueConn,
        prefix,
        defaultJobOptions: {
          removeOnComplete: 200,
          removeOnFail: 200,
        },
      });
      this.previewQueues.set(prefix, previewQueue);
    }
    return { queue: previewQueue ?? null, prefix };
  }

  private async dispatchRoutineSerialized(
    tenantId: string,
    routineId: string,
    effectivePreviewJobId: string | null,
  ): Promise<void> {
    const { queue, prefix: effectivePrefix } = this.getTargetQueue(effectivePreviewJobId);
    const redisClient = this.redis.getClient();
    if (!queue || !redisClient) return;

    const lockKey = `${effectivePrefix}:lock:routine:${routineId}`;
    const lockToken = randomUUID();
    const acquired = await this.acquireLock(redisClient, lockKey, lockToken, 5_000, 3_000);
    if (!acquired) {
      this.logger.warn(`Не удалось захватить блокировку диспетчера ${lockKey}`);
      return;
    }

    try {
      const routine = await this.prisma.workflow.findFirst({
        where: { id: routineId, tenantId },
        select: { concurrency: true },
      });
      if (!routine) return;

      const dispatchedSetKey = `${effectivePrefix}:dispatched:${routineId}`;
      const [activeDbRuns, dispatchedIds] = await Promise.all([
        this.prisma.workflowRun.findMany({
          where: {
            tenantId,
            workflowId: routineId,
            previewJobId: effectivePreviewJobId,
            status: { in: ['RUNNING', 'AWAITING_CONFIRM', 'PAUSED_ALERT'] },
          },
          select: { id: true },
        }),
        redisClient.smembers(dispatchedSetKey),
      ]);

      const activeIds = new Set<string>([...activeDbRuns.map((r) => r.id), ...dispatchedIds]);
      const freeSlots = Math.max(0, routine.concurrency - activeIds.size);
      if (freeSlots === 0) return;

      const candidates = await this.prisma.workflowRun.findMany({
        where: {
          tenantId,
          workflowId: routineId,
          previewJobId: effectivePreviewJobId,
          status: 'QUEUED',
          id: { notIn: [...activeIds] },
        },
        orderBy: [{ priority: 'asc' }, { queuedAt: 'asc' }],
        take: freeSlots,
        select: { id: true, priority: true },
      });

      for (const candidate of candidates) {
        await redisClient.sadd(dispatchedSetKey, candidate.id);
        await redisClient.pexpire(dispatchedSetKey, 3_600_000);
        try {
          await queue.add(
            'execute-run',
            {
              runId: candidate.id,
              tenantId,
              routineId,
              ...(effectivePreviewJobId !== null && { previewJobId: effectivePreviewJobId }),
            },
            {
              jobId: `run-${candidate.id}-${Date.now()}`,
              priority: Math.max(1, candidate.priority),
            },
          );
        } catch (error) {
          await redisClient.srem(dispatchedSetKey, candidate.id);
          throw error;
        }
      }
    } finally {
      await this.releaseLock(redisClient, lockKey, lockToken);
    }
  }

  private async processJob(data: RunJobData): Promise<void> {
    const redisClient = this.redis.getClient();
    const dispatchedSetKey = `${this.prefix}:dispatched:${data.routineId}`;
    const activeKey = runActiveKey(this.prefix, data.runId);
    this.localActiveRuns.add(data.runId);
    let refresh: ReturnType<typeof setInterval> | null = null;
    if (redisClient) {
      await redisClient.set(activeKey, '1', 'PX', RUN_ACTIVE_TTL_MS).catch(() => undefined);
      refresh = setInterval(() => {
        void redisClient.pexpire(activeKey, RUN_ACTIVE_TTL_MS).catch(() => undefined);
      }, RUN_ACTIVE_REFRESH_MS);
      refresh.unref();
    }
    try {
      await this.executor.execute(data.runId);
    } finally {
      if (refresh) clearInterval(refresh);
      this.localActiveRuns.delete(data.runId);
      if (redisClient) await redisClient.del(activeKey).catch(() => undefined);
      if (redisClient) {
        await redisClient.srem(dispatchedSetKey, data.runId).catch(() => {});
      }
      await this.dispatchRoutine(
        data.tenantId,
        data.routineId,
        this.previewModeJobId ?? data.previewJobId ?? null,
      ).catch((err: unknown) => {
        this.logger.warn(`Ошибка повторного диспетчера ${data.routineId}: ${describeError(err)}`);
      });
    }
  }

  private async acquireLock(
    client: Redis,
    key: string,
    token: string,
    ttlMs: number,
    waitMs: number,
  ): Promise<boolean> {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const res = await client.set(key, token, 'PX', ttlMs, 'NX');
      if (res === 'OK') return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return false;
  }

  private async releaseLock(client: Redis, key: string, token: string): Promise<void> {
    const script = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
    await client.eval(script, 1, key, token).catch(() => {});
  }
}

/**
 * `worker.close()` ждёт активные задачи; дольше `graceMs` — принудительное закрытие
 * (задача останется `RUNNING` в БД, её вернёт `RunRecoveryService`).
 */
export async function closeWorkerGracefully(
  worker: { close(force?: boolean): Promise<void> },
  graceMs: number,
): Promise<'graceful' | 'forced'> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<'forced'>((resolve) => {
    timer = setTimeout(() => resolve('forced'), graceMs);
  });
  const result = await Promise.race([worker.close().then(() => 'graceful' as const), timeout]);
  if (timer) clearTimeout(timer);
  if (result === 'forced') await worker.close(true).catch(() => undefined);
  return result;
}
