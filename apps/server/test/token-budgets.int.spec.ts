import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TokenBudgetListResponseSchema, TokenBudgetStatusSchema } from '@elsync/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import { RealtimeService } from '../src/realtime/realtime.service.js';
import { LLM_HTTP_FETCH, LlmGatewayService } from '../src/usage/llm-gateway.service.js';

/**
 * V3-17: пороги бюджета токенов на реальном PostgreSQL — прогноз `count_tokens` до вызова,
 * факт после, 80 % → `budget.warning`, 100 % → пауза (429) или переключение на локальную модель.
 * Провайдеры — HTTP-моки (`LLM_HTTP_FETCH`).
 */
describe('V3-17: TokenBudgetService + LlmGateway (пороги 80 % / 100 %)', () => {
  let app: INestApplication;
  let baseApi: string;
  let prisma: PrismaService;
  let gateway: LlmGatewayService;
  let anthropicId: string;
  let ollamaId: string;
  let originalProfile: { primary: Prisma.JsonValue; fallbacks: Prisma.JsonValue } | null = null;

  const calls: string[] = [];
  const events: Array<{ type: string; data: unknown }> = [];
  let countTokens = 100;
  let anthropicUsage = { input_tokens: 700, output_tokens: 150 };

  const llmFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push(url);
    if (url.endsWith('/v1/messages/count_tokens')) {
      return Response.json({ input_tokens: countTokens });
    }
    if (url.endsWith('/v1/messages')) {
      return Response.json({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'облачный ответ' }],
        usage: anthropicUsage,
      });
    }
    if (url.endsWith('/api/chat')) {
      return Response.json({
        message: { content: 'локальный ответ' },
        prompt_eval_count: 40,
        eval_count: 10,
      });
    }
    return new Response('not found', { status: 404 });
  };

  async function api(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${baseApi}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  async function putDaily(body: Record<string, unknown>): Promise<void> {
    const res = await api('PUT', '/token-budgets', { scope: 'daily', ...body });
    expect(res.status).toBe(200);
    TokenBudgetStatusSchema.parse(await res.json());
  }

  const ask = () =>
    gateway.complete({
      tenantId: LOCAL_TENANT_ID,
      purpose: 'element_runtime',
      messages: [
        { role: 'system', content: 'Системный контракт пульта' },
        { role: 'user', content: 'Сводка' },
      ],
    });

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) throw new Error('redisUrl не задан (ELSYNC_TEST_REDIS_URL)');
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_v317_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MemoryService)
      .useValue({ health: () => Promise.resolve({ status: 'ok' }) })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .overrideProvider(LLM_HTTP_FETCH)
      .useValue(llmFetch)
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseApi = `${await app.getUrl()}/api/v1`;
    prisma = app.get(PrismaService);
    gateway = app.get(LlmGatewayService);

    const realtime = app.get(RealtimeService);
    const publish = realtime.publish.bind(realtime);
    vi.spyOn(realtime, 'publish').mockImplementation((tenantId, type, data) => {
      if (type.startsWith('budget.')) events.push({ type, data });
      return publish(tenantId, type, data);
    });

    anthropicId = (
      await prisma.aiProvider.create({
        data: { tenantId: LOCAL_TENANT_ID, type: 'ANTHROPIC', name: 'v317 cloud' },
      })
    ).id;
    ollamaId = (
      await prisma.aiProvider.create({
        data: {
          tenantId: LOCAL_TENANT_ID,
          type: 'OLLAMA',
          name: 'v317 local',
          baseUrl: 'http://127.0.0.1:11434',
        },
      })
    ).id;

    const profile = await prisma.modelProfile.findUnique({
      where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose: 'element_runtime' } },
    });
    originalProfile = profile ? { primary: profile.primary, fallbacks: profile.fallbacks } : null;
    const primary = { providerId: anthropicId, modelId: 'claude-test' };
    const fallbacks = [{ providerId: ollamaId, modelId: 'llama-local' }];
    await prisma.modelProfile.upsert({
      where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose: 'element_runtime' } },
      create: { tenantId: LOCAL_TENANT_ID, purpose: 'element_runtime', primary, fallbacks },
      update: { primary, fallbacks },
    });
  });

  beforeEach(async () => {
    calls.length = 0;
    events.length = 0;
    countTokens = 100;
    anthropicUsage = { input_tokens: 700, output_tokens: 150 };
    await prisma.tokenUsage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
    await prisma.tokenBudget.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
  });

  afterAll(async () => {
    try {
      await prisma?.tokenUsage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.tokenBudget.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.modelProfile.updateMany({
        where: { tenantId: LOCAL_TENANT_ID, purpose: 'element_runtime' },
        data: {
          primary: (originalProfile?.primary ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          fallbacks: (originalProfile?.fallbacks ?? []) as Prisma.InputJsonValue,
        },
      });
      await prisma?.aiProvider.deleteMany({ where: { id: { in: [anthropicId, ollamaId] } } });
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
    }
  });

  it('без бюджетов: ни count_tokens, ни событий — один вызов модели', async () => {
    const result = await ask();
    expect(result.text).toBe('облачный ответ');
    expect(calls.filter((u) => u.endsWith('/count_tokens'))).toEqual([]);
    expect(events).toEqual([]);
  });

  it('daily pause: 80 % → budget.warning; затем прогноз ≥ 100 % → 429 без вызова модели', async () => {
    await putDaily({ maxTokens: 1000, warnRatio: 0.8, onLimitAction: 'pause' });

    // Прогноз 100 + 0 < 1000 → вызов; факт 700 + 150 = 850 → пересечение 80 %.
    await ask();
    expect(calls.map((u) => new URL(u).pathname)).toEqual([
      '/v1/messages/count_tokens',
      '/v1/messages',
    ]);
    expect(events).toEqual([
      { type: 'budget.warning', data: { scope: 'daily', ratio: 0.85, action: 'warn' } },
    ]);

    const list = TokenBudgetListResponseSchema.parse(
      await (await api('GET', '/token-budgets')).json(),
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ usedTokens: 850, ratio: 0.85, level: 'warning' });

    // Прогноз 850 + 200 ≥ 1000 → пауза: модель не вызывается.
    calls.length = 0;
    events.length = 0;
    countTokens = 200;
    await expect(ask()).rejects.toMatchObject({ code: 'TOKEN_BUDGET_EXCEEDED', status: 429 });
    expect(calls.map((u) => new URL(u).pathname)).toEqual(['/v1/messages/count_tokens']);
    expect(events).toEqual([
      { type: 'budget.exceeded', data: { scope: 'daily', ratio: 1.05, action: 'pause' } },
    ]);
    expect(await prisma.tokenUsage.count({ where: { tenantId: LOCAL_TENANT_ID } })).toBe(1);
  });

  it('daily switch_to_local: 100 % → вызов уходит в Ollama ($0), budget.exceeded{local_model}', async () => {
    await putDaily({ maxTokens: 1000, onLimitAction: 'switch_to_local' });
    anthropicUsage = { input_tokens: 900, output_tokens: 100 };
    await ask(); // факт 1000 → пересечение 100 %
    expect(events).toEqual([
      { type: 'budget.exceeded', data: { scope: 'daily', ratio: 1, action: 'local_model' } },
    ]);

    calls.length = 0;
    events.length = 0;
    const local = await ask();
    expect(local).toMatchObject({ provider: 'OLLAMA', modelId: 'llama-local', costUsd: 0 });
    expect(calls.map((u) => new URL(u).pathname)).toEqual([
      '/v1/messages/count_tokens',
      '/api/chat',
    ]);
    expect(events).toEqual([
      { type: 'budget.exceeded', data: { scope: 'daily', ratio: 1.1, action: 'local_model' } },
    ]);

    const list = TokenBudgetListResponseSchema.parse(
      await (await api('GET', '/token-budgets')).json(),
    );
    expect(list[0]).toMatchObject({ usedTokens: 1050, level: 'exceeded' });
  });

  it('REST: upsert по (scope, scopeId), валидация scopeId, DELETE 204 → 404', async () => {
    await putDaily({ maxTokens: 500 });
    await putDaily({ maxTokens: 700, warnRatio: 0.5 });
    const list = TokenBudgetListResponseSchema.parse(
      await (await api('GET', '/token-budgets')).json(),
    );
    expect(list).toHaveLength(1);
    expect(list[0]?.budget).toMatchObject({ maxTokens: 700, warnRatio: 0.5, scopeId: null });

    expect((await api('PUT', '/token-budgets', { scope: 'job', maxTokens: 10 })).status).toBe(400);
    expect((await api('PUT', '/token-budgets', { scope: 'daily' })).status).toBe(400);

    const sessionRes = await api('PUT', '/token-budgets', {
      scope: 'session',
      scopeId: 'thread-1',
      maxCostUsd: '1.50',
    });
    expect(sessionRes.status).toBe(200);
    const session = TokenBudgetStatusSchema.parse(await sessionRes.json());
    expect(session).toMatchObject({ usedTokens: 0, level: 'ok', windowStart: null });
    expect(session.budget.maxCostUsd).toBe('1.5');

    const id = list[0]?.budget.id ?? '';
    expect((await api('DELETE', `/token-budgets/${id}`)).status).toBe(204);
    expect((await api('DELETE', `/token-budgets/${id}`)).status).toBe(404);
  });
});
