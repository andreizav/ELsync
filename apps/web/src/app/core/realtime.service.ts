import { Injectable, InjectionToken, type OnDestroy, inject, signal } from '@angular/core';
import type {
  RealtimeEnvelope,
  RealtimeEventType,
  RealtimeEvents,
  RealtimeRoom,
} from '@elsync/shared';
import { REALTIME_NAMESPACE, REALTIME_PATH } from '@elsync/shared/constants';
import { Observable, Subject, filter, map } from 'rxjs';

export interface RealtimeSocketLike {
  readonly connected: boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  disconnect(): unknown;
}

export type RealtimeSocketFactory = (
  namespace: string,
  path: string,
) => Promise<RealtimeSocketLike> | RealtimeSocketLike;

export const REALTIME_SOCKET_FACTORY = new InjectionToken<RealtimeSocketFactory>(
  'REALTIME_SOCKET_FACTORY',
  {
    providedIn: 'root',
    factory: () => async (namespace, path) => {
      const { io } = await import('socket.io-client');
      return io(namespace, {
        path,
        withCredentials: true,
        transports: ['websocket', 'polling'],
      });
    },
  },
);

const REALTIME_ROOM_PATTERN =
  /^(workflow|run|job|chat):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Клиент Socket.IO /realtime с Zod-валидацией конверта и управлением комнатами (§9). */
@Injectable({ providedIn: 'root' })
export class RealtimeService implements OnDestroy {
  private readonly socketFactory = inject(REALTIME_SOCKET_FACTORY);

  private socket: RealtimeSocketLike | null = null;
  private connecting = false;
  private disposed = false;
  private parser: ((raw: unknown) => RealtimeEnvelope) | null = null;
  private readonly envelopeSubject = new Subject<RealtimeEnvelope>();
  private readonly roomCounts = new Map<RealtimeRoom, number>();

  readonly connected = signal(false);
  readonly restarting = signal<{ reason: 'publish' | 'deploy'; etaSec: number } | null>(null);

  readonly events$: Observable<RealtimeEnvelope> = this.envelopeSubject.asObservable();

  connect(): void {
    if (this.socket || this.connecting || this.disposed) return;
    this.connecting = true;
    void this.initConnection();
  }

  disconnect(): void {
    this.disposed = true;
    this.connecting = false;
    if (!this.socket) return;
    this.socket.disconnect();
    this.socket = null;
    this.connected.set(false);
  }

  ngOnDestroy(): void {
    this.disconnect();
    this.envelopeSubject.complete();
  }

  on<K extends RealtimeEventType>(type: K): Observable<RealtimeEvents[K]> {
    return this.envelopeSubject.pipe(
      filter((env): env is RealtimeEnvelope<K> => env.type === type),
      map((env) => env.data),
    );
  }

  onEnvelope<K extends RealtimeEventType>(type: K): Observable<RealtimeEnvelope<K>> {
    return this.envelopeSubject.pipe(
      filter((env): env is RealtimeEnvelope<K> => env.type === type),
    );
  }

  joinRoom(room: RealtimeRoom): () => void {
    if (!REALTIME_ROOM_PATTERN.test(room)) {
      return () => undefined;
    }
    const count = this.roomCounts.get(room) ?? 0;
    this.roomCounts.set(room, count + 1);

    if (count === 0 && this.socket?.connected) {
      this.socket.emit('subscribe', { room });
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.roomCounts.get(room) ?? 0;
      if (current <= 1) {
        this.roomCounts.delete(room);
        if (this.socket?.connected) {
          this.socket.emit('unsubscribe', { room });
        }
      } else {
        this.roomCounts.set(room, current - 1);
      }
    };
  }

  /** Разбор и публикация входящего конверта (для сокета и юнит-тестов). */
  async handleIncoming(raw: unknown): Promise<void> {
    try {
      const parse = await this.ensureParser();
      const envelope = parse(raw);
      if (envelope.type === 'server.restarting') {
        const data = envelope.data as RealtimeEvents['server.restarting'];
        this.restarting.set(data);
      }
      this.envelopeSubject.next(envelope);
    } catch {
      // Игнорируем некорректный пакет, чтобы не ломать поток событий
    }
  }

  private async initConnection(): Promise<void> {
    try {
      const [{ REALTIME_EVENT_TYPES, parseRealtimeEnvelope }, socket] = await Promise.all([
        import('@elsync/shared'),
        this.socketFactory(REALTIME_NAMESPACE, REALTIME_PATH),
      ]);
      this.parser = parseRealtimeEnvelope;

      if (this.disposed) {
        socket.disconnect();
        return;
      }

      this.socket = socket;

      socket.on('connect', () => {
        this.connected.set(true);
        this.restarting.set(null);
        for (const room of this.roomCounts.keys()) {
          socket.emit('subscribe', { room });
        }
      });

      socket.on('disconnect', () => {
        this.connected.set(false);
      });

      for (const eventType of REALTIME_EVENT_TYPES) {
        socket.on(eventType, (payload: unknown) => {
          void this.handleIncoming(payload);
        });
      }

      if (socket.connected) {
        this.connected.set(true);
        for (const room of this.roomCounts.keys()) {
          socket.emit('subscribe', { room });
        }
      }
    } finally {
      this.connecting = false;
    }
  }

  private async ensureParser(): Promise<(raw: unknown) => RealtimeEnvelope> {
    if (this.parser) return this.parser;
    const { parseRealtimeEnvelope } = await import('@elsync/shared');
    this.parser = parseRealtimeEnvelope;
    return parseRealtimeEnvelope;
  }
}
