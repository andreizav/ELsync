import { Inject, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { WebSocketGateway, type OnGatewayConnection, type OnGatewayInit } from '@nestjs/websockets';
import { createAdapter } from '@socket.io/redis-adapter';
import { REALTIME_NAMESPACE, REALTIME_PATH, RealtimeClientEventSchemas } from '@elsync/shared';
import type { Redis } from 'ioredis';
import type { Namespace, Socket } from 'socket.io';
import type { ElsyncRequest } from '../auth/auth.types.js';
import { AUTH_IDENTITY_RESOLVER, type AuthIdentityResolver } from '../auth/identity-resolver.js';
import { describeError } from '../common/timeout.js';
import { isMainRole } from '../app/process-role.js';
import { RedisService } from '../redis/redis.service.js';
import { RealtimeService } from './realtime.service.js';

/**
 * Socket.IO gateway `/realtime` (§9). Через Redis pub/sub (`@socket.io/redis-adapter`)
 * события из превью-инстансов и воркеров доставляются клиентам основного UI.
 */
@WebSocketGateway({
  namespace: REALTIME_NAMESPACE,
  path: REALTIME_PATH,
  cors: { origin: true, credentials: true },
})
export class RealtimeGateway
  implements OnModuleInit, OnGatewayInit, OnGatewayConnection, OnModuleDestroy
{
  private readonly logger = new Logger(RealtimeGateway.name);
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private adapterReady = false;
  private adapterAttached = false;
  private namespace: Namespace | null = null;
  private readonly mainRole = isMainRole();

  constructor(
    private readonly realtime: RealtimeService,
    private readonly redis: RedisService,
    @Inject(AUTH_IDENTITY_RESOLVER) private readonly identityResolver: AuthIdentityResolver,
  ) {}

  /**
   * Redis-адаптер связывает основной сервер и превью-инстансы (§9): события DEMO-прогона из
   * превью доходят до UI. `afterInit` шлюза NestJS вызывает раньше `onModuleInit`, поэтому
   * адаптер подключается тем из них, кто окажется вторым.
   */
  private attachRedisAdapter(): void {
    if (this.adapterAttached || !this.namespace || !this.pubClient || !this.subClient) return;
    this.namespace.server.adapter(createAdapter(this.pubClient, this.subClient));
    this.adapterAttached = true;
  }

  async onModuleInit(): Promise<void> {
    // Процесс worker не поднимает HTTP/WS (V3-12): адаптер ему подключает WorkerRealtimeBridge.
    if (!this.redis.isConfigured || !this.mainRole) return;
    const pub = this.redis.createConnection();
    const sub = this.redis.createConnection();
    if (!pub || !sub) return;
    try {
      await Promise.all([pub.connect(), sub.connect()]);
      this.pubClient = pub;
      this.subClient = sub;
      this.adapterReady = true;
      this.attachRedisAdapter();
    } catch (error) {
      this.logger.warn(`Socket.IO Redis adapter не подключён: ${describeError(error)}`);
    }
  }

  afterInit(namespace: Namespace): void {
    this.namespace = namespace;
    this.attachRedisAdapter();

    // Аутентификация выполняется до отправки CONNECT клиенту, чтобы обработчики
    // `subscribe`/`unsubscribe` в handleConnection всегда успевали навеситься до первого события.
    namespace.use((socket, next) => {
      const fakeReq: ElsyncRequest = {
        method: 'GET',
        url: REALTIME_PATH,
        headers: socket.handshake.headers as Record<string, string | string[] | undefined>,
        params: {},
        query: socket.handshake.query as Record<string, unknown>,
      };
      void this.identityResolver
        .resolve(fakeReq)
        .then((auth) => {
          if (!auth) {
            next(new Error('UNAUTHENTICATED'));
            return;
          }
          socket.data.tenantId = auth.user.tenantId;
          next();
        })
        .catch((error: unknown) => {
          this.logger.warn(`WS connection rejected: ${describeError(error)}`);
          next(new Error('UNAUTHENTICATED'));
        });
    });

    this.realtime.attachNamespace(namespace);
  }

  handleConnection(socket: Socket): void {
    const tenantId = socket.data.tenantId as string | undefined;
    if (!tenantId) {
      socket.disconnect(true);
      return;
    }
    void socket.join(`tenant:${tenantId}`);

    socket.on(
      'subscribe',
      (payload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const parsed = RealtimeClientEventSchemas.subscribe.safeParse(payload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'INVALID_ROOM' });
          return;
        }
        void socket.join(parsed.data.room);
        ack?.({ ok: true });
      },
    );

    socket.on(
      'unsubscribe',
      (payload: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const parsed = RealtimeClientEventSchemas.unsubscribe.safeParse(payload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'INVALID_ROOM' });
          return;
        }
        void socket.leave(parsed.data.room);
        ack?.({ ok: true });
      },
    );
  }

  onModuleDestroy(): void {
    this.pubClient = null;
    this.subClient = null;
    this.adapterReady = false;
  }
}
