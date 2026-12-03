import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  HealthResponseSchema,
  REALTIME_NAMESPACE,
  REALTIME_PATH,
  RoutineDetailSchema,
  RunViewSchema,
  nodeKindFromElementKind,
  type NodeInput,
  type PipelineDataPayload,
} from '@elsync/shared';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { ProcessHeartbeatService } from '../src/app/process-heartbeat.service.js';
import { INBOX_FOLDER_ID, LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { RunsQueueService } from '../src/engine/runs-queue.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import { defineElement } from '../src/nodes/define-node.js';
import type { ElementContext } from '../src/nodes/node-handler.js';
import { NodeRegistry } from '../src/nodes/node-registry.service.js';
import { RedisService } from '../src/redis/redis.service.js';

/**
 * V3-12 Queue Mode: запуск ставит `main` (HTTP), исполняет отдельный инстанс `worker`
 * (без HTTP/WS), а события `workflow.run.*` приходят клиенту Socket.IO, подключённому к `main`,
 * через `@socket.io/redis-adapter`.
 */
describe('Queue Mode: main ставит, worker исполняет (V3-12)', () => {
  let main: INestApplication;
  let worker: TestingModule;
  let baseHttp: string;
  let baseApi: string;
  let prisma: PrismaService;
  const executedBy: string[] = [];

  const source = defineElement({
    key: 'test.qm.source',
    version: '1.0.0',
    kind: 'SOURCE',
    name: { ru: 'QM-источник', en: 'QM source' },
    description: { ru: 'N items', en: 'N items' },
    inputKinds: [],
    outputKinds: ['text'],
    config: z.strictObject({ count: z.int().min(1).max(50).default(5) }),
  });
  const work = defineElement({
    key: 'test.qm.work',
    version: '1.0.0',
    kind: 'MANIPULATOR',
    name: { ru: 'QM-работа', en: 'QM work' },
    description: { ru: 'Отмечает процесс', en: 'Marks the process' },
    inputKinds: ['text'],
    outputKinds: ['text'],
    config: z.strictObject({}),
  });

  function payload(ctx: ElementContext, itemKey: string, data: string): PipelineDataPayload {
    return {
      payloadId: randomUUID(),
      origin: ctx.origin,
      kind: 'text',
      itemKey,
      data,
      meta: {},
      lineage: [],
      producedBy: { nodeId: ctx.node.id, elementKey: 'test.qm', elementVersion: '1.0.0' },
      createdAt: new Date().toISOString(),
    };
  }

  /** Обработчики регистрируются в обоих инстансах; метка показывает, кто реально исполнил. */
  function registerHandlers(registry: NodeRegistry, label: string): void {
    registry.register(source, {
      async countHint(ctx) {
        return (ctx.node.config as { count?: number }).count ?? 5;
      },
      async *enumerate(ctx) {
        const count = (ctx.node.config as { count?: number }).count ?? 5;
        for (let i = 1; i <= count; i++) yield payload(ctx, `qm-${i}`, `raw-${i}`);
      },
    });
    registry.register(work, {
      async process(input: NodeInput, ctx: ElementContext) {
        executedBy.push(label);
        return payload(ctx, input.current.itemKey, `${String(input.current.data)}@${label}`);
      },
    });
  }

  async function buildModule(): Promise<TestingModule> {
    return Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MemoryService)
      .useValue({ health: () => Promise.resolve({ status: 'ok' }) })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .compile();
  }

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl)
      throw new Error('redisUrl не задан: нужен тестовый Redis (ELSYNC_TEST_REDIS_URL)');
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_qm_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_WORKER_SHUTDOWN_GRACE_MS', '5000');

    vi.stubEnv('ELSYNC_PROCESS_ROLE', 'main');
    main = configureApp((await buildModule()).createNestApplication({ logger: false }));
    await main.listen(0, '127.0.0.1');
    baseHttp = await main.getUrl();
    baseApi = `${baseHttp}/api/v1`;
    prisma = main.get(PrismaService);

    for (const def of [source, work]) {
      await prisma.nodeDefinition.upsert({
        where: {
          tenantId_key_version: {
            tenantId: LOCAL_TENANT_ID,
            key: def.manifest.key,
            version: def.manifest.version,
          },
        },
        create: {
          tenantId: LOCAL_TENANT_ID,
          key: def.manifest.key,
          version: def.manifest.version,
          kind: nodeKindFromElementKind(def.manifest.kind),
          origin: 'BUILTIN',
          status: 'PUBLISHED',
          name: def.manifest.name,
          description: def.manifest.description,
          configSchema: def.manifest.configSchema as Prisma.InputJsonObject,
          inputKinds: def.manifest.inputKinds,
          outputKinds: def.manifest.outputKinds,
          requiredSecrets: [],
          exposeApi: false,
          exposeMcp: false,
          implementationPath: def.implementationPath,
        },
        update: {},
      });
    }
    registerHandlers(main.get(NodeRegistry), 'main');

    vi.stubEnv('ELSYNC_PROCESS_ROLE', 'worker');
    worker = await buildModule();
    worker.useLogger(false);
    await worker.init();
    registerHandlers(worker.get(NodeRegistry), 'worker');
    vi.stubEnv('ELSYNC_PROCESS_ROLE', 'main');
  });

  afterAll(async () => {
    try {
      await prisma?.workflowRun.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.nodeInstance.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.workflow.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, name: { startsWith: 'QM ' } },
      });
      await prisma?.nodeDefinition.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, key: { startsWith: 'test.qm.' } },
      });
    } finally {
      await worker?.close().catch(() => undefined);
      await main?.close();
      vi.unstubAllEnvs();
    }
  });

  async function api(method: string, path: string, body?: unknown) {
    const res = await fetch(`${baseApi}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : undefined };
  }

  async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Таймаут ожидания условия (${timeoutMs} мс)`);
  }

  async function health() {
    return HealthResponseSchema.parse((await api('GET', '/health')).json);
  }

  it('роли: main не потребляет workflow_runs, worker потребляет; heartbeat воркера виден в main', async () => {
    expect(main.get(RunsQueueService).consumesRuns).toBe(false);
    expect(worker.get(RunsQueueService).consumesRuns).toBe(true);
    expect(main.get(ProcessHeartbeatService).role).toBe('main');
    expect(worker.get(ProcessHeartbeatService).role).toBe('worker');

    await waitUntil(async () => ((await health()).components.workers?.alive ?? 0) >= 1);
    const h = await health();
    expect(h.processRole).toBe('main');
    expect(h.components.workers).toMatchObject({ status: 'ok', role: 'main' });
  });

  it('запуск из main исполняет worker, события workflow.run.* приходят в Socket.IO main', async () => {
    const created = await api('POST', '/routines', {
      folderId: INBOX_FOLDER_ID,
      name: 'QM Сценарий',
      executionMode: 'auto',
      concurrency: 1,
    });
    expect(created.status).toBe(201);
    const routineId = RoutineDetailSchema.parse(created.json).routine.id;
    const srcId = randomUUID();
    const workId = randomUUID();
    const saved = await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'test.qm.source',
          elementVersion: '1.0.0',
          label: 'Source',
          config: { count: 5 },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
        {
          id: workId,
          elementKey: 'test.qm.work',
          elementVersion: '1.0.0',
          label: 'Work',
          config: {},
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 200, y: 0 },
        },
      ],
      edges: [{ id: randomUUID(), from: srcId, to: workId }],
      triggers: [],
    });
    expect(saved.status).toBe(200);

    const socket: Socket = await new Promise((resolve, reject) => {
      const s = io(`${baseHttp}${REALTIME_NAMESPACE}`, {
        path: REALTIME_PATH,
        transports: ['websocket'],
      });
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
    const events: string[] = [];
    try {
      await new Promise<void>((resolve) => {
        socket.emit('subscribe', { room: `workflow:${routineId}` }, () => resolve());
      });
      for (const type of [
        'workflow.run.started',
        'workflow.run.progress',
        'workflow.run.finished',
      ]) {
        socket.on(type, () => events.push(type));
      }

      executedBy.length = 0;
      const started = await api('POST', `/routines/${routineId}/runs`, {});
      expect(started.status).toBe(201);
      const run = RunViewSchema.parse(started.json);

      await waitUntil(async () => {
        const r = RunViewSchema.parse((await api('GET', `/runs/${run.id}`)).json);
        return r.status === 'SUCCEEDED';
      });
      await waitUntil(async () => events.includes('workflow.run.finished'), 5_000);

      expect(executedBy).toHaveLength(5);
      expect(new Set(executedBy)).toEqual(new Set(['worker']));
      expect(events).toContain('workflow.run.progress');

      const redis = main.get(RedisService).getClient();
      const prefix = process.env['BULLMQ_PREFIX'] ?? '';
      expect(await redis?.exists(`${prefix}:workflow_runs:meta`)).toBe(1);
      expect(await redis?.exists(`${prefix}:runs:meta`)).toBe(0);
    } finally {
      socket.disconnect();
    }
  });

  it('остановка воркера → heartbeat снят, main показывает workers degraded', async () => {
    await worker.close();
    const h = await health();
    expect(h.components.workers).toMatchObject({ status: 'degraded', alive: 0, role: 'main' });
    expect(h.status).toBe('degraded');
  });
});
