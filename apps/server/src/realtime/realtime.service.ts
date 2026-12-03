import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  REALTIME_EVENT_ROOMS,
  REALTIME_V3_EVENT_ROOMS,
  parseRealtimeEnvelope,
  parseRealtimeEnvelopeV3,
  realtimeEventToV3,
  type HealthResponse,
  type RealtimeEnvelope,
  type RealtimeEventType,
  type RealtimeEvents,
  type RealtimeRoomKind,
  type RealtimeRoomKindV3,
} from '@elsync/shared';
import type { Namespace } from 'socket.io';
import { LOCAL_TENANT_ID } from '../database/seed-database.js';
import { HealthService } from '../app/health.service.js';

export interface RealtimeRoomContext {
  /** Комнаты `routine:<id>` (V2) и `workflow:<id>` (V3, V3-06). */
  routineId?: string;
  runId?: string;
  jobId?: string;
  chatId?: string;
}

const CORE_STATUS_INTERVAL_MS = 15_000;

/**
 * Единая шина Socket.IO-событий (§9). Формирует типизированный конверт, валидирует через
 * `parseRealtimeEnvelope` и доставляет в комнаты из `REALTIME_EVENT_ROOMS`.
 */
@Injectable()
export class RealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private namespace: Namespace | null = null;
  private statusTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly health: HealthService) {}

  attachNamespace(namespace: Namespace): void {
    this.namespace = namespace;
    this.startCoreStatusHeartbeat();
  }

  onModuleDestroy(): void {
    if (this.statusTimer) {
      clearInterval(this.statusTimer);
      this.statusTimer = null;
    }
    this.namespace = null;
  }

  publish<K extends RealtimeEventType>(
    tenantId: string,
    type: K,
    data: RealtimeEvents[K],
    context: RealtimeRoomContext = {},
  ): RealtimeEnvelope<K> {
    const envelope = parseRealtimeEnvelope({
      type,
      ts: new Date().toISOString(),
      tenantId,
      data,
    }) as RealtimeEnvelope<K>;

    const ns = this.namespace;
    if (!ns) return envelope;

    this.emitTo(ns, this.resolveRooms(tenantId, type, context), type, envelope);
    this.publishV3Mirror(ns, tenantId, type, data, context);
    return envelope;
  }

  /**
   * V3-06: дубль `routine.*`/`run.*` как `workflow.*` в комнаты V3 (`workflow:<id>`, `run:<id>`)
   * до перехода web в V3-07. Сбой построения дубля не ломает V2-доставку.
   */
  private publishV3Mirror<K extends RealtimeEventType>(
    ns: Namespace,
    tenantId: string,
    type: K,
    data: RealtimeEvents[K],
    context: RealtimeRoomContext,
  ): void {
    try {
      const mirror = realtimeEventToV3(type, data);
      if (!mirror) return;
      const envelope = parseRealtimeEnvelopeV3({
        type: mirror.type,
        ts: new Date().toISOString(),
        tenantId,
        data: mirror.data,
      });
      const kinds: readonly RealtimeRoomKindV3[] = REALTIME_V3_EVENT_ROOMS[mirror.type];
      const rooms: string[] = [];
      for (const kind of kinds) {
        if (kind === 'tenant') rooms.push(`tenant:${tenantId}`);
        if (kind === 'workflow' && context.routineId) rooms.push(`workflow:${context.routineId}`);
        if (kind === 'run' && context.runId) rooms.push(`run:${context.runId}`);
        if (kind === 'job' && context.jobId) rooms.push(`job:${context.jobId}`);
        if (kind === 'chat' && context.chatId) rooms.push(`chat:${context.chatId}`);
      }
      this.emitTo(ns, rooms, mirror.type, envelope);
    } catch (error) {
      this.logger.warn(
        `V3-дубль события ${type} не построен: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private emitTo(ns: Namespace, rooms: readonly string[], type: string, envelope: unknown): void {
    const [firstRoom, ...restRooms] = rooms;
    if (!firstRoom) return;
    let emitter = ns.to(firstRoom);
    for (const room of restRooms) {
      emitter = emitter.to(room);
    }
    emitter.emit(type, envelope);
  }

  private resolveRooms(
    tenantId: string,
    type: RealtimeEventType,
    context: RealtimeRoomContext,
  ): string[] {
    const kinds: readonly RealtimeRoomKind[] = REALTIME_EVENT_ROOMS[type];
    const rooms: string[] = [];
    for (const kind of kinds) {
      if (kind === 'tenant') rooms.push(`tenant:${tenantId}`);
      if (kind === 'routine' && context.routineId) rooms.push(`routine:${context.routineId}`);
      if (kind === 'run' && context.runId) rooms.push(`run:${context.runId}`);
      if (kind === 'job' && context.jobId) rooms.push(`job:${context.jobId}`);
      if (kind === 'chat' && context.chatId) rooms.push(`chat:${context.chatId}`);
    }
    return rooms;
  }

  private startCoreStatusHeartbeat(): void {
    if (this.statusTimer) return;
    this.statusTimer = setInterval(() => {
      void this.emitCoreStatus();
    }, CORE_STATUS_INTERVAL_MS);
    this.statusTimer.unref();
  }

  private async emitCoreStatus(): Promise<void> {
    if (!this.namespace) return;
    try {
      const h: HealthResponse = await this.health.check();
      const status = h.publishing ? 'restarting' : h.status === 'ok' ? 'active' : 'degraded';
      this.publish(LOCAL_TENANT_ID, 'core.status', { status, components: h.components });
    } catch (error) {
      this.logger.warn(
        `core.status error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
