import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AgentMessageSchema,
  PreviewStatusSchema,
  REALTIME_NAMESPACE,
  REALTIME_PATH,
  RoutineDetailSchema,
  RunViewSchema,
  type AgentJobStatus,
  type PreviewLifecycleStatus,
} from '@elsync/shared';
import { Queue } from 'bullmq';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { AI_WORKER_FETCH } from '../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  INBOX_FOLDER_ID,
  LOCAL_OWNER_USER_ID,
  LOCAL_TENANT_ID,
} from '../src/database/seed-database.js';
import { RUNS_QUEUE_NAME, previewRunsPrefix } from '../src/engine/runs-queue.service.js';
import { McpTokenService } from '../src/mcp/mcp-token.service.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import {
  PREVIEW_COMMAND_RUNNER,
  PREVIEW_CONFIG,
  PREVIEW_SPAWN_FN,
  type PreviewCommandInput,
  type PreviewCommandRunner,
  type PreviewSpawnFn,
  type PreviewSpawnInput,
} from '../src/preview/preview-build.js';
import { previewTokenRedisKey } from '../src/preview/preview-proxy.service.js';
import { RedisService } from '../src/redis/redis.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  WorktreeService,
  type WorktreeCommandRunner,
} from '../src/worktrees/worktree.service.js';

const execFileAsync = promisify(execFile);
const FAKE_PREVIEW_SERVER = fileURLToPath(
  new URL('./fixtures/fake-preview-server.mjs', import.meta.url),
);

/** Worktree уже собирался: превью пересобирает только затронутые пакеты. */
async function markServerBuilt(wtPath: string): Promise<void> {
  await mkdir(path.join(wtPath, 'apps/server/dist'), { recursive: true });
  await writeFile(path.join(wtPath, 'apps/server/dist/main.js'), '// built\n', 'utf8');
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args]);
  return stdout.trim();
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Таймаут ожидания условия (${timeoutMs} мс)`);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function encodeMaskedTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const mask = randomBytes(4);
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x81;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    const byte = payload[i] ?? 0;
    const m = mask[i % 4] ?? 0;
    masked[i] = byte ^ m;
  }
  return Buffer.concat([header, mask, masked]);
}

function parseServerTextFrame(buffer: Buffer): { text: string; remaining: Buffer } | null {
  if (buffer.length < 2) return null;
  const second = buffer[1] ?? 0;
  let payloadLen = second & 0x7f;
  let offset = 2;
  if (payloadLen === 126) {
    if (buffer.length < 4) return null;
    payloadLen = buffer.readUInt16BE(2);
    offset = 4;
  }
  if (buffer.length < offset + payloadLen) return null;
  const text = buffer.subarray(offset, offset + payloadLen).toString('utf8');
  return { text, remaining: buffer.subarray(offset + payloadLen) };
}

async function rawWebSocketUpgrade(
  baseHttp: string,
  reqPath: string,
  headers: Record<string, string> = {},
): Promise<
  | { upgraded: false; status: number }
  | {
      upgraded: true;
      sendText: (text: string) => void;
      readNextText: (timeoutMs?: number) => Promise<string>;
      close: () => void;
    }
> {
  const url = new URL(baseHttp);
  const wsKey = randomBytes(16).toString('base64');

  return new Promise((resolve, reject) => {
    const req = http.request({
      host: url.hostname,
      port: Number(url.port),
      method: 'GET',
      path: reqPath,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
        ...headers,
      },
    });

    req.once('response', (res) => {
      res.resume();
      resolve({ upgraded: false, status: res.statusCode ?? 0 });
    });

    req.once('upgrade', (_res, socket: Duplex, head: Buffer) => {
      let buf = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const textQueue: string[] = [];
      let waiter: ((text: string) => void) | null = null;

      const drain = (): void => {
        while (true) {
          const parsed = parseServerTextFrame(buf);
          if (!parsed) break;
          buf = Buffer.from(parsed.remaining);
          if (waiter) {
            const w = waiter;
            waiter = null;
            w(parsed.text);
          } else {
            textQueue.push(parsed.text);
          }
        }
      };

      drain();
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        drain();
      });

      resolve({
        upgraded: true,
        sendText(text: string): void {
          socket.write(encodeMaskedTextFrame(text));
        },
        readNextText(timeoutMs = 5_000): Promise<string> {
          const queued = textQueue.shift();
          if (queued !== undefined) return Promise.resolve(queued);
          return new Promise<string>((resText, rejText) => {
            const timer = setTimeout(() => {
              waiter = null;
              rejText(new Error('Таймаут чтения WS-сообщения'));
            }, timeoutMs);
            timer.unref();
            waiter = (txt) => {
              clearTimeout(timer);
              resText(txt);
            };
          });
        },
        close(): void {
          socket.destroy();
        },
      });
    });

    req.once('error', reject);
    req.end();
  });
}

describe('PreviewInstanceManager, cookie/HTTP+WS proxy, DEMO preview queue, preview mode (T08b Phase 4)', () => {
  let app: INestApplication;
  let baseHttp: string;
  let baseApi: string;
  let prisma: PrismaService;
  let redis: RedisService;
  let worktrees: WorktreeService;
  let mcpTokens: McpTokenService;

  let tempRoot: string;
  let repoDir: string;
  let worktreesDir: string;
  let artifactsDir: string;
  let fsRootDir: string;
  let mainPrefix: string;

  const capturedCommands: PreviewCommandInput[] = [];
  const capturedSpawns: PreviewSpawnInput[] = [];
  const spawnedChildren: ReturnType<typeof spawn>[] = [];

  const mockWorktreeRunner: WorktreeCommandRunner = {
    async runGateStep() {
      return { ok: true, durationMs: 5 };
    },
  };

  const mockPreviewCommandRunner: PreviewCommandRunner = {
    async run(input) {
      capturedCommands.push(input);
      return { ok: true };
    },
  };

  const mockPreviewSpawnFn: PreviewSpawnFn = (input) => {
    capturedSpawns.push(input);
    const child = spawn(process.execPath, [FAKE_PREVIEW_SERVER], {
      cwd: input.cwd,
      env: input.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    spawnedChildren.push(child);
    return child;
  };

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) {
      throw new Error('Требуется Redis из elsync-dev');
    }

    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-t08b-preview-'));
    tempRoot = await realpath(rawTmp);
    repoDir = path.join(tempRoot, 'repo');
    worktreesDir = path.join(tempRoot, 'worktrees');
    artifactsDir = path.join(tempRoot, 'artifacts');
    fsRootDir = path.join(tempRoot, 'files');

    await mkdir(repoDir, { recursive: true });
    await mkdir(artifactsDir, { recursive: true });
    await mkdir(fsRootDir, { recursive: true });
    await writeFile(path.join(fsRootDir, 'sample.txt'), 'preview sample input\n', 'utf8');

    await execFileAsync('git', ['init', '-b', 'main', repoDir]);
    await git(repoDir, 'config', 'user.name', 'Elsync Test');
    await git(repoDir, 'config', 'user.email', 'test@elsync.local');
    await writeFile(path.join(repoDir, 'README.md'), '# elsync preview test repo\n', 'utf8');
    await git(repoDir, 'add', '.');
    await git(repoDir, 'commit', '-m', 'chore: init');

    mainPrefix = `elsync_t08b_prev_${randomBytes(3).toString('hex')}`;
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', mainPrefix);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_REPO_DIR', repoDir);
    vi.stubEnv('ELSYNC_WORKTREES_DIR', worktreesDir);
    vi.stubEnv('ELSYNC_ARTIFACTS_DIR', artifactsDir);
    vi.stubEnv('ELSYNC_FS_ROOTS', fsRootDir);
    vi.stubEnv('PREVIEW_PORT_MIN', '14100');
    vi.stubEnv('PREVIEW_PORT_MAX', '14120');
    vi.stubEnv('PREVIEW_HEALTH_INTERVAL_MS', '150');
    vi.stubEnv('PREVIEW_HEALTH_TIMEOUT_MS', '500');
    vi.stubEnv('PREVIEW_STARTUP_TIMEOUT_MS', '5000');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AI_WORKER_FETCH)
      .useValue(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
      .overrideProvider(MemoryService)
      .useValue({
        health: () => Promise.resolve({ status: 'ok' }),
        searchByText: () => Promise.resolve([]),
        upsertTexts: () => Promise.resolve(),
      })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .overrideProvider(WORKTREE_COMMAND_RUNNER)
      .useValue(mockWorktreeRunner)
      .overrideProvider(PREVIEW_COMMAND_RUNNER)
      .useValue(mockPreviewCommandRunner)
      .overrideProvider(PREVIEW_SPAWN_FN)
      .useValue(mockPreviewSpawnFn)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseHttp = await app.getUrl();
    baseApi = `${baseHttp}/api/v1`;

    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    worktrees = app.get(WorktreeService);
    mcpTokens = app.get(McpTokenService);
  });

  beforeEach(() => {
    capturedCommands.length = 0;
    capturedSpawns.length = 0;
  });

  afterAll(async () => {
    try {
      for (const child of spawnedChildren) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }
      await prisma?.mcpAccessToken.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.userInputRequest.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.workflowRun.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentJob.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.worktree.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.nodeInstance.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.triggerState.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.workflow.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.cliAgent.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, agentJobs: { none: {} } },
      });
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function api(
    method: string,
    route: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) {
    const res = await fetch(`${baseApi}${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(headers ?? {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
  }

  function connectSocket(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const socket = io(`${baseHttp}${REALTIME_NAMESPACE}`, {
        path: REALTIME_PATH,
        transports: ['websocket'],
      });
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', reject);
    });
  }

  it('headless preview без apps/web/** → нет web build, cookie-сессия + HTTP/WS прокси (403 без cookie → 200/101 с cookie)', async () => {
    const job = await worktrees.createWorktreeForJob(
      LOCAL_TENANT_ID,
      {
        kind: 'CREATE_NODE',
        nodeKind: 'ACTION',
        text: 'Server-only node change',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      },
      { slugHint: 'preview-headless' },
    );
    if (!job.worktreeId) throw new Error('missing worktreeId');
    const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });

    await mkdir(path.join(wt.path, 'apps/server/src/nodes/actions/demo'), {
      recursive: true,
    });
    await writeFile(
      path.join(wt.path, 'apps/server/src/nodes/actions/demo/handler.ts'),
      'export const demo = 1;\n',
      'utf8',
    );
    await git(wt.path, 'add', '.');
    await git(wt.path, 'commit', '-m', 'feat: server-only change');
    await markServerBuilt(wt.path);

    const beforeStatus = PreviewStatusSchema.parse(
      (await api('GET', `/agent-jobs/${job.id}/preview`)).json,
    );
    expect(beforeStatus.status).toBe('stopped');
    expect(beforeStatus.port).toBeNull();

    const startedRes = await api('POST', `/agent-jobs/${job.id}/preview/start`, {});
    expect(startedRes.status).toBe(200);
    const started = PreviewStatusSchema.parse(startedRes.json);
    expect(started.status).toBe('running');
    expect(started.port).toBeGreaterThanOrEqual(14100);
    expect(started.port).toBeLessThanOrEqual(14120);
    expect(started.url).toBe(`/preview/${job.id}/`);
    expect(started.hasWebBuild).toBe(false);

    // Дифф не затрагивает apps/web/** и packages/shared/** → только build, без web build!
    expect(capturedCommands).toHaveLength(1);
    expect(capturedCommands[0]).toMatchObject({
      phase: 'build',
      command: 'pnpm',
      args: ['--filter', `...[${wt.baseCommit}]`, 'build'],
    });
    expect(capturedCommands.some((c) => c.phase === 'web_build')).toBe(false);

    // Проверка env и args запускаемого процесса
    expect(capturedSpawns).toHaveLength(1);
    const sp = capturedSpawns[0];
    expect(sp?.args[0]).toBe(path.join(wt.path, 'apps', 'server', 'dist', 'main.js'));
    expect(sp?.env).toMatchObject({
      ELSYNC_MODE: 'preview',
      PREVIEW_JOB_ID: job.id,
      PREVIEW_HAS_WEB_BUILD: '0',
      PORT: String(started.port),
      HOST: '127.0.0.1',
      ELSYNC_BIND_HOST: '127.0.0.1',
      BULLMQ_PREFIX: `preview:${job.id}`,
    });

    const wtAfter = await prisma.worktree.findUniqueOrThrow({ where: { id: wt.id } });
    expect(wtAfter.previewPort).toBe(started.port);
    expect(wtAfter.previewUrl).toBe(`/preview/${job.id}/`);
    expect(wtAfter.previewPid).toBeTypeOf('number');

    // Без cookie → 403 для HTTP и WS upgrade
    const noCookieHttp = await fetch(`${baseHttp}/preview/${job.id}/hello?x=1`);
    expect(noCookieHttp.status).toBe(403);

    const badCookieHttp = await fetch(`${baseHttp}/preview/${job.id}/hello?x=1`, {
      headers: { cookie: 'elsync_preview=invalid-token' },
    });
    expect(badCookieHttp.status).toBe(403);

    const noCookieWs = await rawWebSocketUpgrade(baseHttp, `/preview/${job.id}/ws`);
    expect(noCookieWs.upgraded).toBe(false);
    if (!noCookieWs.upgraded) {
      expect(noCookieWs.status).toBe(403);
    }

    // Получаем cookie через GET /api/v1/agent-jobs/:id/preview/session
    const sessRes = await api('GET', `/agent-jobs/${job.id}/preview/session`);
    expect(sessRes.status).toBe(204);
    const setCookie = sessRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('elsync_preview=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain(`Path=/preview/${job.id}/`);

    const cookiePair = setCookie.split(';')[0] ?? '';
    const rawToken = cookiePair.slice('elsync_preview='.length);
    const expectedHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
    const storedHash = await redis.getClient()?.get(previewTokenRedisKey(job.id));
    expect(storedHash).toBe(expectedHash);

    // Режим redirect=1
    const redirectRes = await api('GET', `/agent-jobs/${job.id}/preview/session?redirect=1`);
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get('location')).toBe(`/preview/${job.id}/`);
    const redirectCookiePair = (redirectRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // HTTP GET и POST через прокси с валидной cookie → 200, префикс /preview/<jobId> срезан
    const proxiedGet = await fetch(`${baseHttp}/preview/${job.id}/hello?x=42`, {
      headers: { cookie: redirectCookiePair },
    });
    expect(proxiedGet.status).toBe(200);
    const echoedGet = (await proxiedGet.json()) as {
      method: string;
      url: string;
      headers: Record<string, string>;
    };
    expect(echoedGet.method).toBe('GET');
    expect(echoedGet.url).toBe('/hello?x=42');
    expect(echoedGet.headers['x-forwarded-prefix']).toBe(`/preview/${job.id}`);
    expect(echoedGet.headers['cookie']).toBeUndefined();

    const proxiedPost = await fetch(`${baseHttp}/preview/${job.id}/submit`, {
      method: 'POST',
      headers: { cookie: redirectCookiePair, 'content-type': 'application/json' },
      body: JSON.stringify({ ping: 'pong' }),
    });
    expect(proxiedPost.status).toBe(200);
    const echoedPost = (await proxiedPost.json()) as { method: string; url: string; body: string };
    expect(echoedPost.method).toBe('POST');
    expect(echoedPost.url).toBe('/submit');
    expect(echoedPost.body).toBe('{"ping":"pong"}');

    // WebSocket upgrade через прокси с cookie + проверка удержания соединения > 1.1 с (engine.io destroyUpgradeTimeout)
    const ws = await rawWebSocketUpgrade(baseHttp, `/preview/${job.id}/ws?v=1`, {
      cookie: redirectCookiePair,
    });
    expect(ws.upgraded).toBe(true);
    if (ws.upgraded) {
      try {
        ws.sendText('hello-ws-1');
        expect(await ws.readNextText()).toBe('echo:/ws?v=1:hello-ws-1');
        await new Promise((r) => setTimeout(r, 1100));
        ws.sendText('hello-ws-2');
        expect(await ws.readNextText()).toBe('echo:/ws?v=1:hello-ws-2');
      } finally {
        ws.close();
      }
    }

    await api('POST', `/agent-jobs/${job.id}/discard`, {});
  });

  it('дифф с apps/web/** запускает сборку web с --base-href /preview/<jobId>/', async () => {
    const job = await worktrees.createWorktreeForJob(
      LOCAL_TENANT_ID,
      {
        kind: 'CREATE_ELEMENT',
        elementKind: 'MANIPULATOR',
        text: 'Web UI element change',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      },
      { slugHint: 'preview-web' },
    );
    if (!job.worktreeId) throw new Error('missing worktreeId');
    const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });

    await mkdir(path.join(wt.path, 'apps/web/src/app/elements/demo'), { recursive: true });
    await writeFile(
      path.join(wt.path, 'apps/web/src/app/elements/demo/card.ts'),
      'export const card = true;\n',
      'utf8',
    );
    await git(wt.path, 'add', '.');
    await git(wt.path, 'commit', '-m', 'feat: web component');

    const res = await api('POST', `/agent-jobs/${job.id}/preview/start`, {});
    expect(res.status).toBe(200);
    const status = PreviewStatusSchema.parse(res.json);
    expect(status.status).toBe('running');
    expect(status.hasWebBuild).toBe(true);

    expect(capturedCommands).toHaveLength(2);
    // Свежий worktree без dist сервера (режим /work) — первая сборка полная.
    expect(capturedCommands[0]).toMatchObject({ phase: 'build', args: ['build'] });
    expect(capturedCommands[1]).toMatchObject({
      phase: 'web_build',
      command: 'pnpm',
      args: ['--filter', 'web', 'build', '--base-href', `/preview/${job.id}/`],
    });

    await api('POST', `/agent-jobs/${job.id}/preview/stop`, {});
    const stopped = PreviewStatusSchema.parse(
      (await api('GET', `/agent-jobs/${job.id}/preview`)).json,
    );
    expect(stopped.status).toBe('stopped');
    expect(stopped.port).toBeNull();

    await api('POST', `/agent-jobs/${job.id}/discard`, {});
  });

  it('DEMO-запуск попадает в preview-очередь (не берётся main-воркером), preview-инстанс в ELSYNC_MODE=preview обрабатывает его и McpPreviewRunner.runPreview работает', async () => {
    // 1. Создаём DEMO-рутину с local.folder.source -> ui.notify.receiver
    const createdRoutine = RoutineDetailSchema.parse(
      (await api('POST', '/routines', { folderId: INBOX_FOLDER_ID, name: 'Demo Queue Routine' }))
        .json,
    );
    const routineId = createdRoutine.routine.id;
    const srcId = randomUUID();
    const dstId = randomUUID();

    await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'local.folder.source',
          elementVersion: '1.0.0',
          label: 'Folder',
          config: { path: fsRootDir },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: false,
          position: { x: 0, y: 0 },
        },
        {
          id: dstId,
          elementKey: 'ui.notify.receiver',
          elementVersion: '1.0.0',
          label: 'Notify',
          config: { title: 'Preview Done' },
          contextMode: 'result_only',
          preserveIncomingKind: false,
          status: 'DRAFT',
          approved: false,
          position: { x: 250, y: 0 },
        },
      ],
      edges: [{ id: randomUUID(), from: srcId, to: dstId }],
      triggers: [],
    });

    await prisma.workflow.update({
      where: { id: routineId },
      data: { status: 'DEMO' },
    });
    await prisma.workflowVersion.updateMany({
      where: { workflowId: routineId },
      data: { status: 'DEMO' },
    });

    const job = await worktrees.createWorktreeForJob(
      LOCAL_TENANT_ID,
      {
        kind: 'CREATE_ROUTINE',
        folderId: INBOX_FOLDER_ID,
        routineId,
        text: 'Demo preview queue test',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      },
      { slugHint: 'demo-queue' },
    );
    await prisma.workflow.update({
      where: { id: routineId },
      data: { worktreeJobId: job.id },
    });

    const startPreviewRes = await api('POST', `/agent-jobs/${job.id}/preview/start`, {});
    expect(startPreviewRes.status).toBe(200);

    // 2. Запускаем DEMO-прогон до старта preview-воркера → задача лежит в preview:<jobId>:runs, main-воркер её не берёт
    const runStartRes = await api('POST', `/routines/${routineId}/runs`, {});
    expect(runStartRes.status).toBe(201);
    const queuedRun = RunViewSchema.parse(runStartRes.json);
    expect(queuedRun.target).toBe('PREVIEW');
    expect(queuedRun.previewJobId).toBe(job.id);

    const inspectConn = redis.createConnection();
    if (!inspectConn) throw new Error('missing redis connection');
    await inspectConn.connect();
    const previewQueue = new Queue(RUNS_QUEUE_NAME, {
      connection: inspectConn,
      prefix: previewRunsPrefix(job.id),
    });
    const mainQueue = new Queue(RUNS_QUEUE_NAME, {
      connection: inspectConn,
      prefix: mainPrefix,
    });

    let previewApp: INestApplication | null = null;
    try {
      const states = ['prioritized', 'waiting', 'active', 'delayed', 'completed'] as const;
      const previewJobs = await previewQueue.getJobs([...states]);
      expect(previewQueue.opts.prefix).toBe(`preview:${job.id}`);
      expect(previewJobs.some((j) => (j.data as { runId?: string }).runId === queuedRun.id)).toBe(
        true,
      );

      const mainJobs = await mainQueue.getJobs([...states]);
      expect(mainJobs.some((j) => (j.data as { runId?: string }).runId === queuedRun.id)).toBe(
        false,
      );

      // Ждём 250 мс и убеждаемся, что основной воркер не забрал preview-запуск
      await new Promise((r) => setTimeout(r, 250));
      const stillQueued = RunViewSchema.parse((await api('GET', `/runs/${queuedRun.id}`)).json);
      expect(stillQueued.status).toBe('QUEUED');

      // 3. Поднимаем реальное приложение в режиме ELSYNC_MODE=preview + BULLMQ_PREFIX=preview:<jobId>
      vi.stubEnv('ELSYNC_MODE', 'preview');
      vi.stubEnv('PREVIEW_JOB_ID', job.id);
      vi.stubEnv('BULLMQ_PREFIX', previewRunsPrefix(job.id));

      const previewModule = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(AI_WORKER_FETCH)
        .useValue(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
        .overrideProvider(MemoryService)
        .useValue({
          health: () => Promise.resolve({ status: 'ok' }),
          searchByText: () => Promise.resolve([]),
          upsertTexts: () => Promise.resolve(),
        })
        .overrideProvider(QDRANT_CLIENT)
        .useValue({})
        .overrideProvider(PREVIEW_CONFIG)
        .useValue({ previewMode: true })
        .compile();

      previewApp = configureApp(previewModule.createNestApplication({ logger: false }));
      await previewApp.listen(0, '127.0.0.1');
      // Восстанавливаем env процесса для main `app`, пока previewApp работает со своим PREVIEW_CONFIG и prefix
      vi.stubEnv('ELSYNC_MODE', '');
      vi.stubEnv('PREVIEW_JOB_ID', '');
      vi.stubEnv('BULLMQ_PREFIX', mainPrefix);

      const previewBaseApi = `${await previewApp.getUrl()}/api/v1`;

      // Guard preview-режима: POST /routines запрещён (403), GET /runs разрешён
      const forbiddenCreate = await fetch(`${previewBaseApi}/routines`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ folderId: INBOX_FOLDER_ID, name: 'Blocked' }),
      });
      expect(forbiddenCreate.status).toBe(403);
      expect(await forbiddenCreate.json()).toMatchObject({
        error: { code: 'PREVIEW_MUTATION_FORBIDDEN' },
      });

      // Preview-воркер забирает queuedRun и доводит до SUCCEEDED
      await waitUntil(async () => {
        const r = RunViewSchema.parse((await api('GET', `/runs/${queuedRun.id}`)).json);
        return r.status === 'SUCCEEDED' || r.status === 'FAILED';
      });
      const finishedRun = RunViewSchema.parse((await api('GET', `/runs/${queuedRun.id}`)).json);
      expect(finishedRun.status).toBe('SUCCEEDED');
      expect(finishedRun.itemsDone).toBe(1);

      // 4. Вызываем MCP run_preview через McpPreviewRunner
      const issued = await mcpTokens.issueJobToken(LOCAL_TENANT_ID, job.id, {
        createdByUserId: LOCAL_OWNER_USER_ID,
      });
      const mcpPreviewRes = await api(
        'POST',
        '/mcp/tools/call',
        { name: 'run_preview', arguments: { reprocess: true } },
        { authorization: `Bearer ${issued.token}` },
      );
      expect(mcpPreviewRes.status).toBe(200);
      expect(mcpPreviewRes.json).toMatchObject({
        isError: false,
        structuredContent: {
          ok: true,
          status: 'SUCCEEDED',
          progress: { itemsDone: 1, itemsFailed: 0 },
        },
      });
    } finally {
      vi.stubEnv('ELSYNC_MODE', '');
      vi.stubEnv('PREVIEW_JOB_ID', '');
      vi.stubEnv('BULLMQ_PREFIX', mainPrefix);
      await previewApp?.close();
      await previewQueue.close();
      await mainQueue.close();
      inspectConn.disconnect(false);
      await api('POST', `/agent-jobs/${job.id}/discard`, {});
    }
  });

  it('падение health-check (SIGKILL фикстуры) → agent.job.status с ошибкой + AgentMessage, restart и discard останавливают процесс', async () => {
    const job = await worktrees.createWorktreeForJob(
      LOCAL_TENANT_ID,
      {
        kind: 'CREATE_ELEMENT',
        elementKind: 'MANIPULATOR',
        text: 'Health check crash test',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      },
      { slugHint: 'preview-health-fail' },
    );
    if (!job.worktreeId) throw new Error('missing worktreeId');

    const socket = await connectSocket();
    const statusEvents: Array<{
      jobId: string;
      status: AgentJobStatus;
      previewStatus?: PreviewLifecycleStatus;
      error?: string;
    }> = [];

    try {
      await new Promise<void>((resolve) => {
        socket.emit('subscribe', { room: `job:${job.id}` }, () => resolve());
      });
      socket.on(
        'agent.job.status',
        (env: {
          data: {
            jobId: string;
            status: AgentJobStatus;
            previewStatus?: PreviewLifecycleStatus;
            error?: string;
          };
        }) => {
          if (env.data.jobId === job.id) {
            statusEvents.push(env.data);
          }
        },
      );

      const started = PreviewStatusSchema.parse(
        (await api('POST', `/agent-jobs/${job.id}/preview/start`, {})).json,
      );
      expect(started.status).toBe('running');

      const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });
      if (!wt.previewPid) throw new Error('missing previewPid');

      // Убиваем процесс фикстуры → health-check / обработчик сбоя фиксирует ошибку
      process.kill(wt.previewPid, 'SIGKILL');

      await waitUntil(async () =>
        statusEvents.some((e) => e.previewStatus === 'failed' && Boolean(e.error)),
      );

      const failedStatus = PreviewStatusSchema.parse(
        (await api('GET', `/agent-jobs/${job.id}/preview`)).json,
      );
      expect(failedStatus.status).toBe('failed');
      expect(failedStatus.port).toBeNull();
      expect(failedStatus.error).toBeTruthy();

      const msgs = z
        .array(AgentMessageSchema)
        .parse((await api('GET', `/agent-jobs/${job.id}/messages`)).json);
      expect(msgs.some((m) => m.role === 'system')).toBe(true);

      // Restart поднимает превью заново, а discard убивает дочерний процесс
      const restarted = PreviewStatusSchema.parse(
        (await api('POST', `/agent-jobs/${job.id}/preview/restart`, {})).json,
      );
      expect(restarted.status).toBe('running');
      const wtRestarted = await prisma.worktree.findUniqueOrThrow({
        where: { id: job.worktreeId },
      });
      const restartedPid = wtRestarted.previewPid;
      expect(restartedPid).toBeTypeOf('number');

      const discardRes = await api('POST', `/agent-jobs/${job.id}/discard`, {});
      expect(discardRes.status).toBe(200);
      if (restartedPid) {
        await waitUntil(async () => !isProcessAlive(restartedPid), 3_000);
        expect(isProcessAlive(restartedPid)).toBe(false);
      }
    } finally {
      socket.disconnect();
    }
  });
});
