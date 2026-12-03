import { hostname } from 'node:os';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { ProcessRole, WorkersHealth } from '@elsync/shared';
import { describeError } from '../common/timeout.js';
import { RedisService } from '../redis/redis.service.js';
import {
  isPreviewProcess,
  isWorkerRole,
  redisKeyPrefix,
  resolveProcessRole,
} from './process-role.js';

/** TTL ключа heartbeat и период обновления (§2.1, V3-12). */
export const PROC_HEARTBEAT_TTL_MS = 15_000;
export const PROC_HEARTBEAT_INTERVAL_MS = 5_000;

/** Значение ключа `proc:<role>:<hostname>:<pid>`. */
export interface ProcHeartbeat {
  role: ProcessRole;
  hostname: string;
  pid: number;
  busy: number;
  startedAt: string;
}

export function procKey(prefix: string, role: ProcessRole, host: string, pid: number): string {
  return `${prefix}:proc:${role}:${host}:${pid}`;
}

/** Разбор значения heartbeat: чужой/битый JSON игнорируется (null). */
export function parseProcHeartbeat(raw: string | null): ProcHeartbeat | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ProcHeartbeat>;
    if (
      (v.role === 'all' || v.role === 'main' || v.role === 'worker') &&
      typeof v.hostname === 'string' &&
      typeof v.pid === 'number' &&
      typeof v.busy === 'number' &&
      typeof v.startedAt === 'string'
    ) {
      return {
        role: v.role,
        hostname: v.hostname,
        pid: v.pid,
        busy: v.busy,
        startedAt: v.startedAt,
      };
    }
  } catch {
    // не наш ключ — пропускаем
  }
  return null;
}

/**
 * Сводка воркеров для `components.workers`: `alive` — процессы, исполняющие `workflow_runs`
 * (`worker`/`all`), `busy` — сумма активных запусков. У `main` без живых воркеров — `degraded`.
 */
export function summarizeWorkers(
  role: ProcessRole,
  beats: readonly ProcHeartbeat[],
): WorkersHealth {
  const executors = beats.filter((b) => isWorkerRole(b.role));
  const alive = executors.length;
  const busy = executors.reduce((sum, b) => sum + Math.max(0, Math.trunc(b.busy)), 0);
  if (alive === 0) {
    return {
      status: 'degraded',
      message: 'нет живых воркеров workflow_runs',
      alive,
      busy,
      role,
    };
  }
  return { status: 'ok', alive, busy, role };
}

/**
 * Redis-heartbeat процесса (§2.1): каждые 5 с пишет `proc:<role>:<hostname>:<pid>` (TTL 15 с),
 * чтобы `main` видел живых `worker` в `GET /health` и `core.status`. В превью не пишется.
 */
@Injectable()
export class ProcessHeartbeatService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ProcessHeartbeatService.name);
  private readonly host = hostname();
  private readonly startedAt = new Date().toISOString();
  private timer: ReturnType<typeof setInterval> | null = null;
  private busyProvider: () => number = () => 0;
  private lastBeatAt = 0;
  /** Роль фиксируется при создании: main и worker могут жить в одном процессе (int-тесты). */
  private readonly processRole: ProcessRole = resolveProcessRole();

  constructor(private readonly redis: RedisService) {}

  get role(): ProcessRole {
    return this.processRole;
  }

  /** Источник счётчика активных запусков (регистрирует очередь `workflow_runs`). */
  setBusyProvider(provider: () => number): void {
    this.busyProvider = provider;
  }

  /** Heartbeat записан не позже TTL назад — для loopback `/healthz` воркера. */
  isAlive(now = Date.now()): boolean {
    return now - this.lastBeatAt < PROC_HEARTBEAT_TTL_MS;
  }

  current(): ProcHeartbeat {
    return {
      role: this.role,
      hostname: this.host,
      pid: process.pid,
      busy: this.busyProvider(),
      startedAt: this.startedAt,
    };
  }

  onApplicationBootstrap(): void {
    if (isPreviewProcess() || !this.redis.isConfigured) return;
    void this.beat();
    this.timer = setInterval(() => {
      void this.beat();
    }, PROC_HEARTBEAT_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const client = this.redis.getClient();
    if (!client || isPreviewProcess()) return;
    await client
      .del(procKey(redisKeyPrefix(), this.role, this.host, process.pid))
      .catch(() => undefined);
  }

  async beat(): Promise<void> {
    const client = this.redis.getClient();
    if (!client) return;
    const value = this.current();
    try {
      await client.set(
        procKey(redisKeyPrefix(), value.role, value.hostname, value.pid),
        JSON.stringify(value),
        'PX',
        PROC_HEARTBEAT_TTL_MS,
      );
      this.lastBeatAt = Date.now();
    } catch (error) {
      this.logger.warn(`heartbeat не записан: ${describeError(error)}`);
    }
  }

  /** Все живые процессы (по TTL-ключам) префикса. */
  async listAlive(): Promise<ProcHeartbeat[]> {
    const client = this.redis.getClient();
    if (!client) return [];
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = await client.scan(
        cursor,
        'MATCH',
        `${redisKeyPrefix()}:proc:*`,
        'COUNT',
        200,
      );
      cursor = next;
      keys.push(...batch);
    } while (cursor !== '0');
    if (keys.length === 0) return [];
    const values = await client.mget(...keys);
    return values.map(parseProcHeartbeat).filter((b): b is ProcHeartbeat => b !== null);
  }

  /** `components.workers`: свой процесс учитывается, даже если Redis недоступен. */
  async workersHealth(): Promise<WorkersHealth> {
    const role = this.role;
    let beats: ProcHeartbeat[] = [];
    let redisError: string | null = null;
    if (this.redis.isConfigured) {
      try {
        beats = await this.listAlive();
      } catch (error) {
        redisError = describeError(error);
      }
    }
    const self = this.current();
    if (
      !beats.some((b) => b.pid === self.pid && b.hostname === self.hostname && b.role === self.role)
    ) {
      beats.push(self);
    }
    const summary = summarizeWorkers(role, beats);
    return redisError && summary.status === 'degraded'
      ? { ...summary, message: `heartbeat недоступен: ${redisError}` }
      : summary;
  }
}
