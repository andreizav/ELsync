import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HealthResponseSchema } from '@elsync/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';

describe('GET /api/v1/health', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    vi.stubEnv('ELSYNC_GIT_COMMIT', '2BA2828');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it('отвечает 200 и телом по контракту HealthResponse', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    expect(res.status).toBe(200);

    const body = HealthResponseSchema.parse(await res.json());
    expect(body).toMatchObject({
      status: 'ok',
      version: '0.1.0',
      gitCommit: '2ba2828',
      publishing: false,
      components: {},
    });
  });

  it('без префикса /api/v1 эндпоинта нет', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(404);
  });
});
