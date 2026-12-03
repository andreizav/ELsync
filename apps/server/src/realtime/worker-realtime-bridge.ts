import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createAdapter } from '@socket.io/redis-adapter';
import { REALTIME_NAMESPACE } from '@elsync/shared';
import type { Redis } from 'ioredis';
import { Server } from 'socket.io';
import { isMainRole, isPreviewProcess } from '../app/process-role.js';
import { describeError } from '../common/timeout.js';
import { RedisService } from '../redis/redis.service.js';
import { RealtimeService } from './realtime.service.js';

/**
 * Кросс-процессный Socket.IO для `ELSYNC_PROCESS_ROLE=worker` (§2.1, §11, V3-12).
 * У воркера нет HTTP/WS-сервера, поэтому `RealtimeService` получает namespace автономного
 * `Server` без `listen()` с `@socket.io/redis-adapter`: `emit` в комнату уходит в Redis pub/sub
 * и доставляется клиентам, подключённым к `main`. `core.status` воркер не рассылает.
 */
@Injectable()
export class WorkerRealtimeBridge implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerRealtimeBridge.name);
  private io: Server | null = null;
  private pub: Redis | null = null;
  private sub: Redis | null = null;
  private readonly mainRole = isMainRole();

  constructor(
    private readonly realtime: RealtimeService,
    private readonly redis: RedisService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.mainRole || isPreviewProcess() || !this.redis.isConfigured) return;
    const pub = this.redis.createConnection();
    const sub = this.redis.createConnection();
    if (!pub || !sub) return;
    try {
      await Promise.all([pub.connect(), sub.connect()]);
    } catch (error) {
      this.logger.warn(`worker: Redis adapter Socket.IO не подключён: ${describeError(error)}`);
      return;
    }
    this.pub = pub;
    this.sub = sub;
    const io = new Server({ serveClient: false });
    io.adapter(createAdapter(pub, sub));
    this.io = io;
    this.realtime.attachNamespace(io.of(REALTIME_NAMESPACE), { coreStatus: false });
  }

  onModuleDestroy(): void {
    // У Server без HTTP нет engine — `io.close()` упал бы; pub/sub-подключения закрывает
    // RedisService при остановке, здесь только отпускаем ссылки.
    this.io = null;
    this.pub = null;
    this.sub = null;
  }
}
