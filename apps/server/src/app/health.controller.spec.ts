import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ErrorResponseSchema, HealthResponseSchema, type ComponentHealth } from '@elsync/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiWorkerService } from '../ai-worker/ai-worker.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { MemoryService, QDRANT_CLIENT } from '../memory/memory.service.js';
import { RedisService } from '../redis/redis.service.js';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';
import { ProcessHeartbeatService } from './process-heartbeat.service.js';

/** Реальные БД/Redis/Qdrant здесь не нужны: проверяется сборка ответа из компонентов. */
const db = { health: vi.fn<(timeoutMs: number) => Promise<ComponentHealth>>() };
const redis = {
  isConfigured: false,
  health: vi.fn<(timeoutMs: number) => Promise<ComponentHealth>>(),
};
const memory = { health: vi.fn<(timeoutMs: number) => Promise<ComponentHealth>>() };
const aiWorker = { health: vi.fn<(timeoutMs: number) => Promise<ComponentHealth>>() };

describe('GET /api/v1/health', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    vi.stubEnv('ELSYNC_GIT_COMMIT', '2BA2828');
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(db)
      .overrideProvider(RedisService)
      .useValue(redis)
      .overrideProvider(MemoryService)
      .useValue(memory)
      .overrideProvider(AiWorkerService)
      .useValue(aiWorker)
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  beforeEach(() => {
    db.health.mockResolvedValue({ status: 'ok' });
    redis.health.mockResolvedValue({ status: 'ok' });
    memory.health.mockResolvedValue({ status: 'ok' });
    aiWorker.health.mockResolvedValue({ status: 'ok' });
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  async function getHealth() {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    return { status: res.status, body: HealthResponseSchema.parse(await res.json()) };
  }

  it('отвечает 200 и телом по контракту HealthResponse с db, redis и qdrant', async () => {
    const { status, body } = await getHealth();
    expect(status).toBe(200);
    expect(body).toEqual({
      status: 'ok',
      version: '0.1.0',
      gitCommit: '2ba2828',
      publishing: false,
      processRole: 'all',
      components: {
        db: { status: 'ok' },
        redis: { status: 'ok' },
        qdrant: { status: 'ok' },
        aiWorker: { status: 'ok' },
        // V3-12: роль all сама исполняет workflow_runs — один живой воркер даже без Redis.
        workers: { status: 'ok', alive: 1, busy: 0, role: 'all' },
      },
    });
    expect(db.health).toHaveBeenCalledWith(expect.any(Number));
  });

  it('недоступная БД → status degraded, HTTP 200, причина в components.db', async () => {
    db.health.mockResolvedValue({ status: 'down', message: 'connect ECONNREFUSED' });
    const { status, body } = await getHealth();
    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.db).toEqual({ status: 'down', message: 'connect ECONNREFUSED' });
    expect(body.components.qdrant).toEqual({ status: 'ok' });
  });

  it('Qdrant без коллекции → degraded', async () => {
    memory.health.mockResolvedValue({
      status: 'degraded',
      message: 'коллекция elsync_experience_v1 не создана',
    });
    const { body } = await getHealth();
    expect(body.status).toBe('degraded');
    expect(body.components.qdrant?.status).toBe('degraded');
  });

  it('V3-12: роль main без живых воркеров → components.workers degraded', async () => {
    const role = vi.spyOn(app.get(ProcessHeartbeatService), 'role', 'get').mockReturnValue('main');
    try {
      const { status, body } = await getHealth();
      expect(status).toBe(200);
      expect(body.processRole).toBe('main');
      expect(body.status).toBe('degraded');
      expect(body.components.workers).toMatchObject({
        status: 'degraded',
        alive: 0,
        busy: 0,
        role: 'main',
      });
    } finally {
      role.mockRestore();
    }
  });

  it('без префикса /api/v1 эндпоинта нет', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(404);
  });

  it('неизвестный путь API — 404 в формате { error }', async () => {
    const res = await fetch(`${baseUrl}/api/v1/no-such-endpoint`);
    expect(res.status).toBe(404);
    expect(ErrorResponseSchema.parse(await res.json()).error.code).toBe('NOT_FOUND');
  });

  it('health доступен без аутентификации и отдаёт x-request-id', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`, { headers: { 'x-request-id': 'probe-1' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('probe-1');
  });
});
