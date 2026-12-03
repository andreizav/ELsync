import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AgentJobViewSchema,
  AnswerUserInputSecretResponseSchema,
  CreateMcpAccessTokenResponseSchema,
  ElementInvokeResponseSchema,
  McpAccessTokenViewSchema,
  REALTIME_NAMESPACE,
  REALTIME_PATH,
  RoutineDetailSchema,
  UserInputRequestSchema,
  type AgentJobStatus,
} from '@elsync/shared';
import sharp from 'sharp';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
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
import { ArtifactsService } from '../src/nodes/artifacts.service.js';
import { McpTokenService } from '../src/mcp/mcp-token.service.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import { SecretsService } from '../src/secrets/secrets.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  type WorktreeCommandRunner,
} from '../src/worktrees/worktree.service.js';

const execFileAsync = promisify(execFile);
const FAKE_CLAUDE_PATH = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const MCP_DIST_BIN = fileURLToPath(new URL('../dist/mcp/stdio/main.js', import.meta.url));

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args]);
  return stdout.trim();
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Таймаут ожидания условия (${timeoutMs} мс)`);
}

function spawnStdioMcpClient(args: string[], env: Record<string, string>) {
  if (!existsSync(MCP_DIST_BIN)) {
    throw new Error(`Собранный бинарь ${MCP_DIST_BIN} не найден; выполните pnpm build`);
  }
  const child = spawn(process.execPath, [MCP_DIST_BIN, ...args], {
    env: { PATH: process.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  let buffer = '';
  let stderr = '';
  const pending = new Map<
    number,
    { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as Record<string, unknown>;
        const id = msg['id'];
        if (typeof id === 'number' && pending.has(id)) {
          const entry = pending.get(id);
          pending.delete(id);
          entry?.resolve(msg);
        }
      }
      nl = buffer.indexOf('\n');
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });

  child.on('close', (code) => {
    for (const entry of pending.values()) {
      entry.reject(new Error(`elsync-mcp завершился (${String(code)}): ${stderr}`));
    }
    pending.clear();
  });

  return {
    request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method: string, params?: Record<string, unknown>): void {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close(): Promise<{ code: number | null; stderr: string }> {
      child.stdin.end();
      const code = await new Promise<number | null>((resolve) => {
        if (child.exitCode !== null) {
          resolve(child.exitCode);
          return;
        }
        const timer = setTimeout(() => {
          child.kill('SIGTERM');
          resolve(child.exitCode);
        }, 3000);
        timer.unref();
        child.once('close', (c) => {
          clearTimeout(timer);
          resolve(c);
        });
      });
      return { code, stderr };
    },
  };
}

describe('MCP gateway, elsync-mcp stdio, UserInputRequests SECRET flow (T08b Phase 3)', () => {
  let app: INestApplication;
  let baseHttp: string;
  let baseApi: string;
  let prisma: PrismaService;
  let secrets: SecretsService;
  let artifacts: ArtifactsService;
  let mcpTokens: McpTokenService;

  let tempRoot: string;
  let repoDir: string;
  let worktreesDir: string;
  let artifactsDir: string;

  const mockCommandRunner: WorktreeCommandRunner = {
    async runGateStep() {
      return { ok: true, durationMs: 5 };
    },
  };

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) {
      throw new Error('Требуется Redis из elsync-dev');
    }

    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-t08b-mcp-'));
    tempRoot = await realpath(rawTmp);
    repoDir = path.join(tempRoot, 'repo');
    worktreesDir = path.join(tempRoot, 'worktrees');
    artifactsDir = path.join(tempRoot, 'artifacts');

    await mkdir(repoDir, { recursive: true });
    await mkdir(artifactsDir, { recursive: true });
    await execFileAsync('git', ['init', '-b', 'main', repoDir]);
    await git(repoDir, 'config', 'user.name', 'Elsync Test');
    await git(repoDir, 'config', 'user.email', 'test@elsync.local');
    await writeFile(path.join(repoDir, 'README.md'), '# elsync mcp test repo\n', 'utf8');
    await git(repoDir, 'add', '.');
    await git(repoDir, 'commit', '-m', 'chore: init');

    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_t08b_mcp_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_REPO_DIR', repoDir);
    vi.stubEnv('ELSYNC_WORKTREES_DIR', worktreesDir);
    vi.stubEnv('ELSYNC_ARTIFACTS_DIR', artifactsDir);
    vi.stubEnv('ELSYNC_CLAUDE_HOME', path.join(tempRoot, 'claude-home'));
    vi.stubEnv('ELSYNC_MCP_BIN', MCP_DIST_BIN);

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
      .useValue(mockCommandRunner)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseHttp = await app.getUrl();
    baseApi = `${baseHttp}/api/v1`;
    vi.stubEnv('ELSYNC_API_URL', baseHttp);

    prisma = app.get(PrismaService);
    secrets = app.get(SecretsService);
    artifacts = app.get(ArtifactsService);
    mcpTokens = app.get(McpTokenService);

    const existingClaude = await prisma.cliAgent.findFirst({
      where: { tenantId: LOCAL_TENANT_ID, type: 'CLAUDE_CLI' },
    });
    if (existingClaude) {
      await prisma.cliAgent.update({
        where: { id: existingClaude.id },
        data: { binPath: FAKE_CLAUDE_PATH, isDefault: true, authMode: 'subscription_login' },
      });
    } else {
      await prisma.cliAgent.create({
        data: {
          tenantId: LOCAL_TENANT_ID,
          type: 'CLAUDE_CLI',
          binPath: FAKE_CLAUDE_PATH,
          isDefault: true,
          authMode: 'subscription_login',
        },
      });
    }
  });

  afterAll(async () => {
    try {
      await prisma?.mcpAccessToken.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.userInputRequest.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentJob.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.worktree.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.tokenUsage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.nodeInstance.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.triggerState.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.workflow.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.cliAgent.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, agentJobs: { none: {} } },
      });
      await prisma?.secret.deleteMany({
        where: {
          tenantId: LOCAL_TENANT_ID,
          OR: [{ name: { startsWith: 'setting:test.' } }, { name: { startsWith: 'user_input:' } }],
        },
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
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : null, text };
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

  it('(a) mcp_ask_user_secret: job → WAITING_USER → POST /user-input-requests/:id/secret → job продолжается, в результате только secret://<id>, AuditLog зафиксирован', async () => {
    const secretValue = `sk-ant-mcp-e2e-${randomBytes(12).toString('hex')}`;
    const socket = await connectSocket();
    const jobStatuses: AgentJobStatus[] = [];
    const inputRequestsEvents: unknown[] = [];

    try {
      const createRes = await api('POST', '/agent-jobs', {
        kind: 'ADD_SETTING',
        text: 'Настрой внешний ключ [scenario:mcp_ask_user_secret] [settingKey:test.mcp.apiKey]',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      });
      expect(createRes.status).toBe(201);
      const job = AgentJobViewSchema.parse(createRes.json);
      if (!job.worktreeId) throw new Error('missing worktreeId');

      await new Promise<void>((resolve) => {
        socket.emit('subscribe', { room: `job:${job.id}` }, () => resolve());
      });
      socket.on('agent.job.status', (env: { data: { jobId: string; status: AgentJobStatus } }) => {
        if (env.data.jobId === job.id) jobStatuses.push(env.data.status);
      });
      socket.on('agent.input_request', (env: { data: { jobId: string } }) => {
        if (env.data.jobId === job.id) inputRequestsEvents.push(env.data);
      });

      // Ждём пока job перейдёт в WAITING_USER и появится PENDING карточка
      let pendingReqId = '';
      await waitUntil(async () => {
        const jobCur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
        if (jobCur.status !== 'WAITING_USER') return false;
        const listRes = await api('GET', `/user-input-requests?status=PENDING&jobId=${job.id}`);
        const list = z.array(UserInputRequestSchema).parse(listRes.json);
        if (list.length === 0) return false;
        pendingReqId = list[0]?.id ?? '';
        return pendingReqId.length > 0;
      });

      expect(inputRequestsEvents.length).toBeGreaterThanOrEqual(1);
      expect(jobStatuses).toContain('WAITING_USER');

      // Передаём секрет через POST /user-input-requests/:id/secret
      const secretRes = await api('POST', `/user-input-requests/${pendingReqId}/secret`, {
        value: secretValue,
      });
      expect(secretRes.status).toBe(200);
      expect(secretRes.text).not.toContain(secretValue);
      const secretParsed = AnswerUserInputSecretResponseSchema.parse(secretRes.json);
      expect(secretParsed.last4).toBe(secretValue.slice(-4));

      // Расшифровывается реальный секрет в SecretsService
      const revealed = await secrets.reveal(LOCAL_TENANT_ID, secretParsed.secretId);
      expect(revealed.reveal()).toBe(secretValue);

      // Ждём завершения задачи
      await waitUntil(async () => {
        const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
        return cur.status === 'READY_FOR_REVIEW' || cur.status === 'FAILED';
      });

      const finished = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
      expect(finished.status).toBe('READY_FOR_REVIEW');
      expect(jobStatuses).toContain('RUNNING');

      // Карточка больше не PENDING
      const pendingAfter = z
        .array(UserInputRequestSchema)
        .parse((await api('GET', `/user-input-requests?status=PENDING&jobId=${job.id}`)).json);
      expect(pendingAfter).toHaveLength(0);

      // Проверяем .elsync/fake-claude-mcp-result.json
      const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });
      const resultFileText = await readFile(
        path.join(wt.path, '.elsync', 'fake-claude-mcp-result.json'),
        'utf8',
      );
      expect(resultFileText).not.toContain(secretValue);
      expect(resultFileText).not.toContain(secretValue.slice(10));

      const resultFile = JSON.parse(resultFileText) as {
        tools: string[];
        askUserResult: {
          content: Array<{ text: string }>;
          structuredContent: { secretRef: string };
        };
      };
      expect(resultFile.tools).toEqual(
        expect.arrayContaining([
          'get_job_context',
          'search_experience',
          'update_workflow_graph',
          'update_routine_graph',
          'ask_user',
          'define_setting',
          'request_secret_value_for_test',
          'run_preview',
          'report_progress',
          'delegate',
          'node__image_grayscale_action',
        ]),
      );
      expect(resultFile.askUserResult.structuredContent).toEqual({
        secretRef: `secret://${secretParsed.secretId}`,
      });
      expect(JSON.parse(resultFile.askUserResult.content[0]?.text ?? '{}')).toEqual({
        secretRef: `secret://${secretParsed.secretId}`,
      });

      // Проверяем AuditLog по MCP-вызовам и инвариант актора
      const audits = await prisma.auditLog.findMany({
        where: { tenantId: LOCAL_TENANT_ID, actorAgentJobId: job.id },
      });
      const actions = audits.map((a) => a.action);
      expect(actions).toContain('mcp.tools.list');
      expect(actions).toContain('mcp.tool.call');
      expect(actions).toContain('user_input_request.secret');
      expect(actions).toContain('secret.put');
      expect(JSON.stringify(audits)).not.toContain(secretValue);
    } finally {
      socket.disconnect();
    }
  });

  it('(b) elsync-mcp --node image.grayscale.action (алиас --element): токен из /mcp-tokens, вызов элемента с изображением, отказ без/с неверным/отозванным токеном', async () => {
    // 1. Создаём токен элемента через POST /mcp-tokens
    const tokenRes = await api('POST', '/mcp-tokens', {
      label: 'Integration grayscale',
      elementKeys: ['image.grayscale'],
      expiresInDays: 7,
    });
    expect(tokenRes.status).toBe(201);
    const createdToken = CreateMcpAccessTokenResponseSchema.parse(tokenRes.json);
    // V2-ключ при выпуске нормализуется в V3 (NODE_KEY_ALIASES).
    expect(createdToken.meta.elementKeys).toEqual(['image.grayscale.action']);
    expect(createdToken.meta.last4).toBe(createdToken.token.slice(-4));

    // GET /mcp-tokens отдаёт только last4, без plaintext
    const listRes = await api('GET', '/mcp-tokens?kind=ELEMENT');
    expect(listRes.status).toBe(200);
    expect(listRes.text).not.toContain(createdToken.token);
    const tokensList = z.array(McpAccessTokenViewSchema).parse(listRes.json);
    expect(
      tokensList.some((t) => t.id === createdToken.meta.id && t.last4 === createdToken.meta.last4),
    ).toBe(true);

    // 2. Готовим тестовое цветное изображение в ArtifactsService
    const pngBuf = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 220, g: 40, b: 80 } },
    })
      .png()
      .toBuffer();
    const srcRef = await artifacts.write(
      'mcp-int-run',
      'payload-1',
      'color.png',
      pngBuf,
      'image/png',
    );

    // 3. Запускаем собранный бинарь elsync-mcp --node image.grayscale.action
    const client = spawnStdioMcpClient(['--node', 'image.grayscale.action'], {
      ELSYNC_API_URL: baseHttp,
      ELSYNC_MCP_TOKEN: createdToken.token,
    });

    try {
      const init = await client.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'int-test', version: '1.0.0' },
      });
      expect(init['result']).toMatchObject({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
      });
      client.notify('notifications/initialized', {});

      const ping = await client.request('ping');
      expect(ping['result']).toEqual({});

      const toolsList = await client.request('tools/list', {});
      const tools = (toolsList['result'] as { tools: Array<{ name: string }> }).tools;
      expect(tools).toHaveLength(1);
      expect(tools[0]?.name).toBe('node__image_grayscale_action');

      // Вызов манипулятора с тестовым изображением
      const callRes = await client.request('tools/call', {
        name: 'node__image_grayscale_action',
        arguments: {
          config: { provider: 'local', nameTemplate: '{name}_bw{ext}' },
          input: { kind: 'image', files: [srcRef] },
        },
      });
      expect(callRes['error']).toBeUndefined();
      const toolResult = callRes['result'] as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      expect(toolResult.isError).toBe(false);
      const invokeResp = ElementInvokeResponseSchema.parse(
        JSON.parse(toolResult.content[0]?.text ?? '{}'),
      );
      expect(invokeResp.element).toEqual({ key: 'image.grayscale.action', version: '1.0.0' });
      expect(invokeResp.outputs[0]?.origin.sourceType).toBe('mcp');
      const outFile = invokeResp.outputs[0]?.files?.[0];
      expect(outFile?.name).toBe('color_bw.png');
      if (!outFile) throw new Error('missing output file');

      const outBuf = await readFile(artifacts.resolveUri(outFile.uri));
      const outMeta = await sharp(outBuf).metadata();
      expect(outMeta.channels).toBe(1);

      // Попытка вызвать другой инструмент (get_job_context) с ELEMENT-токеном отклоняется
      const forbiddenCall = await client.request('tools/call', {
        name: 'get_job_context',
        arguments: {},
      });
      expect(forbiddenCall['error']).toMatchObject({ code: -32003 });
    } finally {
      await client.close();
    }

    // Проверяем AuditLog для ELEMENT-токена
    const elemAudits = await prisma.auditLog.findMany({
      where: { tenantId: LOCAL_TENANT_ID, target: 'mcp_tool:node__image_grayscale_action' },
    });
    expect(elemAudits.length).toBeGreaterThanOrEqual(1);
    expect(elemAudits.every((e) => e.actorUserId === LOCAL_OWNER_USER_ID)).toBe(true);

    // 4. Без токена и с неверным токеном → отказ (HTTP 401 и JSON-RPC error)
    const noAuthHttp = await api('POST', '/mcp/tools/list', {});
    expect(noAuthHttp.status).toBe(401);

    const wrongAuthHttp = await api(
      'POST',
      '/mcp/tools/list',
      {},
      { authorization: 'Bearer wrong_token_123' },
    );
    expect(wrongAuthHttp.status).toBe(401);

    const noTokenClient = spawnStdioMcpClient(['--element', 'image.grayscale'], {
      ELSYNC_API_URL: baseHttp,
    });
    try {
      await noTokenClient.request('initialize', { protocolVersion: '2025-06-18' });
      const res = await noTokenClient.request('tools/list', {});
      expect(res['error']).toMatchObject({ code: -32001 });
    } finally {
      await noTokenClient.close();
    }

    const badTokenClient = spawnStdioMcpClient(['--element', 'image.grayscale'], {
      ELSYNC_API_URL: baseHttp,
      ELSYNC_MCP_TOKEN: 'elsync_mcp_invalid_token_0000',
    });
    try {
      await badTokenClient.request('initialize', { protocolVersion: '2025-06-18' });
      const res = await badTokenClient.request('tools/list', {});
      expect(res['error']).toMatchObject({ code: -32001 });
    } finally {
      await badTokenClient.close();
    }

    // 5. Отзыв токена через DELETE /mcp-tokens/:id → больше не принимается
    const revokeRes = await api('DELETE', `/mcp-tokens/${createdToken.meta.id}`);
    expect(revokeRes.status).toBe(204);

    const revokedHttp = await api(
      'POST',
      '/mcp/tools/list',
      {},
      { authorization: `Bearer ${createdToken.token}` },
    );
    expect(revokedHttp.status).toBe(401);
  });

  it('(c) request_secret_value_for_test всегда отклоняется, а остальные job-инструменты MCP работают', async () => {
    const createRes = await api('POST', '/agent-jobs', {
      kind: 'CREATE_ROUTINE',
      folderId: INBOX_FOLDER_ID,
      text: 'Тест инструментов шлюза MCP [scenario:default]',
      inputMode: 'text',
      model: { agent: 'claude_cli' },
    });
    expect(createRes.status).toBe(201);
    const job = AgentJobViewSchema.parse(createRes.json);
    if (!job.worktreeId || !job.prompt.routineId) throw new Error('missing worktreeId/routineId');

    await waitUntil(async () => {
      const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
      return cur.status === 'READY_FOR_REVIEW' || cur.status === 'FAILED';
    });

    const issued = await mcpTokens.issueJobToken(LOCAL_TENANT_ID, job.id, {
      createdByUserId: LOCAL_OWNER_USER_ID,
    });
    const authHeader = { authorization: `Bearer ${issued.token}` };

    // request_secret_value_for_test через HTTP → 403
    const refuseHttp = await api(
      'POST',
      '/mcp/tools/call',
      {
        name: 'request_secret_value_for_test',
        arguments: { secretRef: 'secret://00000000-0000-4000-8000-000000000099', purpose: 'test' },
      },
      authHeader,
    );
    expect(refuseHttp.status).toBe(403);
    expect(refuseHttp.json).toMatchObject({
      error: { code: 'MCP_SECRET_VALUE_FORBIDDEN' },
    });

    // request_secret_value_for_test через stdio elsync-mcp → JSON-RPC -32003
    const stdioClient = spawnStdioMcpClient([], {
      ELSYNC_API_URL: baseHttp,
      ELSYNC_JOB_TOKEN: issued.token,
    });
    try {
      await stdioClient.request('initialize', { protocolVersion: '2025-06-18' });
      const refuseRpc = await stdioClient.request('tools/call', {
        name: 'request_secret_value_for_test',
        arguments: { secretRef: 'secret://any', purpose: 'debug' },
      });
      expect(refuseRpc['error']).toMatchObject({ code: -32003 });
    } finally {
      await stdioClient.close();
    }

    // get_job_context, update_routine_graph, define_setting, report_progress, run_preview, delegate
    const ctxRes = await api(
      'POST',
      '/mcp/tools/call',
      { name: 'get_job_context', arguments: {} },
      authHeader,
    );
    expect(ctxRes.status).toBe(200);
    expect(ctxRes.json).toMatchObject({
      structuredContent: {
        job: { id: job.id },
        folder: { id: INBOX_FOLDER_ID },
      },
    });

    const srcId = randomUUID();
    const manipId = randomUUID();
    const dstId = randomUUID();
    const graphUpdate = await api(
      'POST',
      '/mcp/tools/call',
      {
        name: 'update_routine_graph',
        arguments: {
          graph: {
            schemaVersion: 1,
            nodes: [
              {
                id: srcId,
                elementKey: 'local.folder.source',
                elementVersion: '1.0.0',
                label: 'Source',
                config: { path: '/tmp/in' },
                contextMode: 'result_only',
                status: 'DEMO',
                approved: false,
                position: { x: 0, y: 0 },
              },
              {
                id: manipId,
                elementKey: 'image.grayscale',
                elementVersion: '1.0.0',
                label: 'Grayscale',
                config: { provider: 'local', nameTemplate: '{name}_bw{ext}' },
                contextMode: 'result_only',
                status: 'DEMO',
                approved: false,
                position: { x: 200, y: 0 },
              },
              {
                id: dstId,
                elementKey: 'local.folder.receiver',
                elementVersion: '1.0.0',
                label: 'Receiver',
                config: { path: '/tmp/out' },
                contextMode: 'result_only',
                preserveIncomingKind: true,
                status: 'DEMO',
                approved: false,
                position: { x: 400, y: 0 },
              },
            ],
            edges: [
              { id: randomUUID(), from: srcId, to: manipId },
              { id: randomUUID(), from: manipId, to: dstId },
            ],
            triggers: [{ id: randomUUID(), type: 'MANUAL', enabled: true, config: {} }],
          },
        },
      },
      authHeader,
    );
    expect(graphUpdate.status).toBe(200);
    const routineDetail = RoutineDetailSchema.parse(
      (await api('GET', `/routines/${job.prompt.routineId}`)).json,
    );
    expect(routineDetail.routine.status).toBe('DEMO');
    expect(routineDetail.draftVersion?.status).toBe('DEMO');
    expect(routineDetail.draftVersion?.graph.nodes).toHaveLength(3);

    const defSetting = await api(
      'POST',
      '/mcp/tools/call',
      {
        name: 'define_setting',
        arguments: {
          key: 'test.customFlag',
          group: 'testing',
          label: { ru: 'Тестовый флаг', en: 'Test flag' },
          type: 'boolean',
          required: false,
        },
      },
      authHeader,
    );
    expect(defSetting.status).toBe(200);
    const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });
    expect(existsSync(path.join(wt.path, 'config/settings/definitions/test.customFlag.json'))).toBe(
      true,
    );

    const prog = await api(
      'POST',
      '/mcp/tools/call',
      {
        name: 'report_progress',
        arguments: { stage: 'graph', message: 'Граф обновлён' },
      },
      authHeader,
    );
    expect(prog.status).toBe(200);

    const preview = await api(
      'POST',
      '/mcp/tools/call',
      { name: 'run_preview', arguments: {} },
      authHeader,
    );
    expect(preview.status).toBe(200);
    expect(preview.json).toMatchObject({
      isError: true,
      structuredContent: { code: 'PREVIEW_NOT_RUNNING' },
    });

    const del = await api(
      'POST',
      '/mcp/tools/call',
      { name: 'delegate', arguments: { agent: 'ollama', task: 'classify' } },
      authHeader,
    );
    expect(del.status).toBe(200);
    expect(del.json).toMatchObject({
      isError: true,
      structuredContent: { code: 'DELEGATE_NOT_CONFIGURED' },
    });

    await mcpTokens.revokeJobTokens(LOCAL_TENANT_ID, job.id);

    // Инвариант AuditLog: все записи имеют actorUserId или actorAgentJobId
    const audits = await prisma.auditLog.findMany({ where: { tenantId: LOCAL_TENANT_ID } });
    expect(audits.length).toBeGreaterThan(0);
    expect(
      audits.every((entry) => entry.actorUserId !== null || entry.actorAgentJobId !== null),
    ).toBe(true);
    expect(audits.some((entry) => entry.target === 'mcp_tool:request_secret_value_for_test')).toBe(
      true,
    );
  });
});
