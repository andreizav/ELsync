import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { ChatReplyLength, ConsoleContext } from '@elsync/shared';
import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { isMainRole, isWorkerRole } from '../app/process-role.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  closeWorkerGracefully,
  previewRunsPrefix,
  WORKER_SHUTDOWN_GRACE_MS,
} from '../engine/runs-queue.service.js';
import { RedisService } from '../redis/redis.service.js';
import { ChatEngineService } from './chat-engine.service.js';

/** Очередь живого чата пульта (§4.1, V3-18): потребитель — роль `worker`. */
export const CHAT_REALTIME_QUEUE_NAME = 'chat_realtime';
/** Живой чат важнее всего остального в очередях (§4.1: приоритет 1). */
export const CHAT_REALTIME_PRIORITY = 1;
/** Реплики `QUEUED` старше этого без задачи в очереди переставляются при старте `main`. */
const RECOVERY_MIN_AGE_MS = 30_000;

export interface ChatReplyJobData {
  tenantId: string;
  threadId: string;
  userMessageId: string;
  replyMessageId: string;
  /** V3-11a: навигационный контекст пульта на момент отправки. */
  context?: ConsoleContext;
  /** Желаемая длина ответа (подсказка в пользовательской реплике промпта). */
  replyLength?: ChatReplyLength;
}

/** Детерминированный `jobId` (одна задача на реплику; `:` BullMQ в своих id не допускает). */
export function chatReplyJobId(replyMessageId: string): string {
  return `chat-${replyMessageId}`;
}

/**
 * Очередь `chat_realtime` (DB-First чат, V3-18): `main` ставит задачу сразу после
 * `INSERT (QUEUED)`, `worker` формирует Sliding Window, стримит дельты в RAM (Socket.IO через
 * Redis adapter) и делает один финальный `UPDATE`. Ограничение «один ответ на тред за раз»
 * держит `ChatService` (409 `CHAT_THREAD_BUSY`), поэтому порядок ответов в треде сохраняется.
 */
@Injectable()
export class ChatRealtimeQueueService
  implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ChatRealtimeQueueService.name);
  private readonly previewJobId =
    process.env['ELSYNC_MODE']?.trim() === 'preview'
      ? process.env['PREVIEW_JOB_ID']?.trim() || null
      : null;
  private readonly prefix =
    process.env['BULLMQ_PREFIX']?.trim() ||
    (this.previewJobId ? previewRunsPrefix(this.previewJobId) : 'elsync');
  private readonly concurrency = Math.max(1, Number(process.env['CHAT_CONCURRENCY'] ?? 4) || 4);
  private queue: Queue<ChatReplyJobData> | null = null;
  private worker: Worker<ChatReplyJobData> | null = null;
  private queueConn: Redis | null = null;
  private workerConn: Redis | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly engine: ChatEngineService,
  ) {}

  /** Процесс потребляет `chat_realtime` (роль `worker`/`all` или превью-инстанс). */
  readonly consumes = this.previewJobId !== null || isWorkerRole();

  get isAvailable(): boolean {
    return this.queue !== null;
  }

  async onModuleInit(): Promise<void> {
    if (!this.redis.isConfigured) return;
    const qConn = this.redis.createConnection();
    const wConn = this.consumes ? this.redis.createConnection() : null;
    if (!qConn) return;
    this.queueConn = qConn;
    this.workerConn = wConn;
    await Promise.all([qConn.connect(), wConn?.connect()]);

    this.queue = new Queue<ChatReplyJobData>(CHAT_REALTIME_QUEUE_NAME, {
      connection: qConn,
      prefix: this.prefix,
      defaultJobOptions: {
        attempts: 1,
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: { age: 24 * 3600, count: 500 },
      },
    });

    if (!wConn) return;
    this.worker = new Worker<ChatReplyJobData>(
      CHAT_REALTIME_QUEUE_NAME,
      async (job: Job<ChatReplyJobData>) => {
        await this.engine.processReply(job.data);
      },
      { connection: wConn, prefix: this.prefix, concurrency: this.concurrency },
    );
    this.worker.on('error', (error) => {
      this.logger.warn(`BullMQ chat_realtime worker error: ${describeError(error)}`);
    });
  }

  /** `main`: реплики, застрявшие в `QUEUED` без задачи (сбой между COMMIT и постановкой). */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.queue || !isMainRole() || this.previewJobId) return;
    const stale = await this.prisma.chatMessage.findMany({
      where: {
        role: 'assistant',
        status: 'QUEUED',
        createdAt: { lt: new Date(Date.now() - RECOVERY_MIN_AGE_MS) },
      },
      select: { id: true, tenantId: true, threadId: true, createdAt: true },
      take: 100,
    });
    for (const reply of stale) {
      if (await this.queue.getJob(chatReplyJobId(reply.id))) continue;
      const user = await this.prisma.chatMessage.findFirst({
        where: {
          tenantId: reply.tenantId,
          threadId: reply.threadId,
          role: 'user',
          createdAt: { lte: reply.createdAt },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      if (!user) continue;
      await this.enqueue({
        tenantId: reply.tenantId,
        threadId: reply.threadId,
        userMessageId: user.id,
        replyMessageId: reply.id,
      });
      this.logger.warn(`chat_realtime: реплика ${reply.id} переставлена в очередь`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      const worker = this.worker;
      this.worker = null;
      await closeWorkerGracefully(worker, WORKER_SHUTDOWN_GRACE_MS).catch(() => {});
    }
    if (this.queue) {
      await this.queue.close().catch(() => {});
      this.queue = null;
    }
    this.workerConn?.disconnect(false);
    this.workerConn = null;
    this.queueConn?.disconnect(false);
    this.queueConn = null;
  }

  /** Без Redis чат не работает: исполнение в обход очереди запрещено (§1.8). */
  assertAvailable(): void {
    if (!this.queue) {
      throw new ElsyncError(
        'QUEUE_UNAVAILABLE',
        'Очередь chat_realtime недоступна: проверьте подключение к Redis',
        { queue: CHAT_REALTIME_QUEUE_NAME },
        { status: 503 },
      );
    }
  }

  async enqueue(data: ChatReplyJobData): Promise<void> {
    this.assertAvailable();
    await this.queue?.add('reply', data, {
      jobId: chatReplyJobId(data.replyMessageId),
      priority: CHAT_REALTIME_PRIORITY,
    });
  }
}
