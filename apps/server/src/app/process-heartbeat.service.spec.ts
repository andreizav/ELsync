import { describe, expect, it, vi } from 'vitest';
import type { RedisService } from '../redis/redis.service.js';
import {
  PROC_HEARTBEAT_TTL_MS,
  ProcessHeartbeatService,
  parseProcHeartbeat,
  procKey,
  summarizeWorkers,
  type ProcHeartbeat,
} from './process-heartbeat.service.js';

function beat(role: ProcHeartbeat['role'], pid: number, busy = 0): ProcHeartbeat {
  return { role, hostname: 'h', pid, busy, startedAt: '2026-12-03T00:00:00.000Z' };
}

/** Мини-Redis в памяти: set/scan/mget/del с TTL (достаточно для heartbeat). */
function fakeRedis() {
  const store = new Map<string, { value: string; expiresAt: number }>();
  const client = {
    set: vi.fn(async (key: string, value: string, _px: 'PX', ttl: number) => {
      store.set(key, { value, expiresAt: Date.now() + ttl });
      return 'OK';
    }),
    scan: vi.fn(async (_cursor: string, _m: 'MATCH', pattern: string) => {
      const prefix = pattern.replace(/\*$/, '');
      const keys = [...store.entries()]
        .filter(([k, v]) => k.startsWith(prefix) && v.expiresAt > Date.now())
        .map(([k]) => k);
      return ['0', keys] as [string, string[]];
    }),
    mget: vi.fn(async (...keys: string[]) => keys.map((k) => store.get(k)?.value ?? null)),
    del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
  };
  const redis = { isConfigured: true, getClient: () => client } as unknown as RedisService;
  return { redis, client, store };
}

describe('ProcessHeartbeatService (V3-12)', () => {
  it('ключ proc:<role>:<hostname>:<pid> под префиксом очередей', () => {
    expect(procKey('elsync', 'worker', 'srv', 42)).toBe('elsync:proc:worker:srv:42');
  });

  it('summarizeWorkers: main без воркеров — degraded, busy суммируется только у исполнителей', () => {
    expect(summarizeWorkers('main', [beat('main', 1, 9)])).toMatchObject({
      status: 'degraded',
      alive: 0,
      busy: 0,
      role: 'main',
    });
    expect(
      summarizeWorkers('main', [beat('main', 1), beat('worker', 2, 3), beat('worker', 3, 1)]),
    ).toEqual({ status: 'ok', alive: 2, busy: 4, role: 'main' });
  });

  it('parseProcHeartbeat отбрасывает чужие/битые значения', () => {
    expect(parseProcHeartbeat(null)).toBeNull();
    expect(parseProcHeartbeat('not json')).toBeNull();
    expect(parseProcHeartbeat(JSON.stringify({ role: 'boss', pid: 1 }))).toBeNull();
    expect(parseProcHeartbeat(JSON.stringify(beat('worker', 7, 2)))).toEqual(beat('worker', 7, 2));
  });

  it('beat пишет ключ с TTL 15 с и busy из провайдера; main видит воркер', async () => {
    vi.stubEnv('ELSYNC_PROCESS_ROLE', 'worker');
    vi.stubEnv('BULLMQ_PREFIX', 'hb_test');
    try {
      const { redis, client } = fakeRedis();
      const worker = new ProcessHeartbeatService(redis);
      worker.setBusyProvider(() => 2);
      expect(worker.isAlive()).toBe(false);
      await worker.beat();
      expect(worker.isAlive()).toBe(true);
      expect(client.set).toHaveBeenCalledWith(
        expect.stringMatching(/^hb_test:proc:worker:/),
        expect.stringContaining('"busy":2'),
        'PX',
        PROC_HEARTBEAT_TTL_MS,
      );

      vi.stubEnv('ELSYNC_PROCESS_ROLE', 'main');
      const main = new ProcessHeartbeatService(redis);
      const health = await main.workersHealth();
      expect(health).toEqual({ status: 'ok', alive: 1, busy: 2, role: 'main' });

      vi.stubEnv('ELSYNC_PROCESS_ROLE', 'worker');
      await worker.onModuleDestroy();
      vi.stubEnv('ELSYNC_PROCESS_ROLE', 'main');
      expect((await main.workersHealth()).status).toBe('degraded');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
