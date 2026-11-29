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
import { RedisService } from '../redis/redis.service.js';
import { RunExecutorService } from './run-executor.service.js';

export const RUNS_QUEUE_NAME = 'runs';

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
}

/**
 * Очередь запусков BullMQ (`runs`) с приоритетами и контролем параллелизма на рутину (§4.1).
 * Ожидающие запуски хранятся в PostgreSQL (`QUEUED`) и ставятся в BullMQ только при наличии
 * свободного слота (`active < routine.concurrency`) в порядке `(priority ASC, queuedAt ASC)`,
 * чтобы `manual` (1) всегда обгонял `cron` (10).
 */
@Injectable()
export class RunsQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RunsQueueService.name);
  private readonly prefix = process.env['BULLMQ_PREFIX']?.trim() || 'elsync';
  private readonly engineConcurrency = Math.max(
    1,
    Number(process.env['ENGINE_CONCURRENCY'] ?? 4) || 4,
  );
  private queue: Queue<RunJobData> | null = null;
  private worker: Worker<RunJobData> | null = null;
  private queueConn: Redis | null = null;
  private workerConn: Redis | null = null;
  private readonly localActiveRuns = new Set<string>();
  private readonly routineChains = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(forwardRef(() => RunExecutorService))
    private readonly executor: RunExecutorService,
  ) {}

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
    await Promise.allSettled([...this.routineChains.values()]);
    if (this.worker) {
      await this.worker.close().catch(() => {});
      this.worker = null;
    }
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

  /**
   * Ставит в BullMQ следующие по приоритету `QUEUED`-запуски рутины в пределах `routine.concurrency`.
   */
  async dispatchRoutine(tenantId: string, routineId: string): Promise<void> {
    if (!this.queue || !this.redis.isConfigured) {
      throw new ElsyncError(
        'QUEUE_UNAVAILABLE',
        'Очередь BullMQ недоступна (REDIS_URL не настроен)',
        undefined,
        { status: 503 },
      );
    }

    const prev = this.routineChains.get(routineId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.dispatchRoutineSerialized(tenantId, routineId));
    this.routineChains.set(routineId, next);
    await next;
  }

  private async dispatchRoutineSerialized(tenantId: string, routineId: string): Promise<void> {
    const queue = this.queue;
    const redisClient = this.redis.getClient();
    if (!queue || !redisClient) return;

    const lockKey = `${this.prefix}:lock:routine:${routineId}`;
    const lockToken = randomUUID();
    const acquired = await this.acquireLock(redisClient, lockKey, lockToken, 5_000, 3_000);
    if (!acquired) {
      this.logger.warn(`Не удалось захватить блокировку диспетчера ${lockKey}`);
      return;
    }

    try {
      const routine = await this.prisma.routine.findFirst({
        where: { id: routineId, tenantId },
        select: { concurrency: true },
      });
      if (!routine) return;

      const dispatchedSetKey = `${this.prefix}:dispatched:${routineId}`;
      const [activeDbRuns, dispatchedIds] = await Promise.all([
        this.prisma.run.findMany({
          where: {
            tenantId,
            routineId,
            status: { in: ['RUNNING', 'AWAITING_CONFIRM', 'PAUSED_ALERT'] },
          },
          select: { id: true },
        }),
        redisClient.smembers(dispatchedSetKey),
      ]);

      const activeIds = new Set<string>([...activeDbRuns.map((r) => r.id), ...dispatchedIds]);
      const freeSlots = Math.max(0, routine.concurrency - activeIds.size);
      if (freeSlots === 0) return;

      const candidates = await this.prisma.run.findMany({
        where: {
          tenantId,
          routineId,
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
            { runId: candidate.id, tenantId, routineId },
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
    this.localActiveRuns.add(data.runId);
    try {
      await this.executor.execute(data.runId);
    } finally {
      this.localActiveRuns.delete(data.runId);
      if (redisClient) {
        await redisClient.srem(dispatchedSetKey, data.runId).catch(() => {});
      }
      await this.dispatchRoutine(data.tenantId, data.routineId).catch((err: unknown) => {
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
