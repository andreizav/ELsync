import { execFile } from 'node:child_process';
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
  AgentMessageSchema,
  CliAgentCheckResultSchema,
  CliAgentViewSchema,
  REALTIME_NAMESPACE,
  REALTIME_PATH,
  RoutineDetailSchema,
  UsageSummaryResponseSchema,
  WorktreeDiffSchema,
  type AgentJobStatus,
} from '@elsync/shared';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { discoverClaudeBinary } from '../src/agents/cli-agents.service.js';
import { AI_WORKER_FETCH } from '../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { INBOX_FOLDER_ID, LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import { SecretsService } from '../src/secrets/secrets.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  type WorktreeCommandRunner,
} from '../src/worktrees/worktree.service.js';

const execFileAsync = promisify(execFile);
const FAKE_CLAUDE_PATH = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));

interface FakeClaudeInvocation {
  pid: number;
  argv: string[];
  envNames: string[];
  cwd: string;
  prompt: string;
  resumeSessionId: string | null;
  modelId: string | null;
  mcpConfigPath: string | null;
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

describe('CliAgentRunner, agent-jobs queue, cli-agents REST и fake-claude (T08b Phase 2)', () => {
  let app: INestApplication;
  let baseHttp: string;
  let baseApi: string;
  let prisma: PrismaService;
  let secrets: SecretsService;

  let tempRoot: string;
  let repoDir: string;
  let worktreesDir: string;
  let fakeAgentId: string;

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

    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-t08b-cli-'));
    tempRoot = await realpath(rawTmp);
    repoDir = path.join(tempRoot, 'repo');
    worktreesDir = path.join(tempRoot, 'worktrees');
    await mkdir(repoDir, { recursive: true });
    await execFileAsync('git', ['init', '-b', 'main', repoDir]);
    await git(repoDir, 'config', 'user.name', 'Elsync Test');
    await git(repoDir, 'config', 'user.email', 'test@elsync.local');
    await writeFile(path.join(repoDir, 'README.md'), '# elsync test repo\n', 'utf8');
    await git(repoDir, 'add', '.');
    await git(repoDir, 'commit', '-m', 'chore: init');

    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_t08b_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_REPO_DIR', repoDir);
    vi.stubEnv('ELSYNC_WORKTREES_DIR', worktreesDir);
    vi.stubEnv('ELSYNC_CLAUDE_HOME', path.join(tempRoot, 'claude-home'));

    const mockAiWorkerFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ status: 'ok' }), { status: 200 });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AI_WORKER_FETCH)
      .useValue(mockAiWorkerFetch)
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

    // Очищаем возможные висячие строки CLAUDE_CLI без задач перед тестом discovery
    await prisma.cliAgent.deleteMany({
      where: { tenantId: LOCAL_TENANT_ID, agentJobs: { none: {} } },
    });
  });

  afterAll(async () => {
    try {
      await prisma?.modelProfile.updateMany({
        where: { tenantId: LOCAL_TENANT_ID, purpose: 'routine_build' },
        data: { primary: Prisma.JsonNull, fallbacks: [] },
      });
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
        where: { tenantId: LOCAL_TENANT_ID, name: { startsWith: 'cli_agent:' } },
      });
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function api(method: string, route: string, body?: unknown) {
    const res = await fetch(`${baseApi}${route}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : null };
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

  it('GET /cli-agents (discovery) и POST /cli-agents/:id/check с реальным claude --version (skip, если бинаря нет)', async (ctx) => {
    const realClaudePath = discoverClaudeBinary();
    if (!realClaudePath) {
      const skipMsg =
        'Бинарь claude отсутствует на PATH — пропуск проверки реального claude --version';
      console.info(`[SKIP] ${skipMsg}`);
      ctx.skip(skipMsg);
      return;
    }

    const listRes = await api('GET', '/cli-agents');
    expect(listRes.status).toBe(200);
    const agents = z.array(CliAgentViewSchema).parse(listRes.json);
    const claudeAgent = agents.find((a) => a.type === 'CLAUDE_CLI');
    expect(claudeAgent).toBeDefined();
    expect(claudeAgent?.binPath).toBe(realClaudePath);
    if (!claudeAgent) throw new Error('missing claudeAgent');

    const checkRes = await api('POST', `/cli-agents/${claudeAgent.id}/check`, {});
    expect(checkRes.status).toBe(200);
    const checked = CliAgentCheckResultSchema.parse(checkRes.json);
    expect(checked.ok).toBe(true);
    expect(checked.version).toBeTruthy();
    expect(checked.agent.lastCheckOk).toBe(true);
    expect(checked.agent.version).toBe(checked.version);
  });

  it('PATCH /cli-agents/:id на fake-claude и проверка --version', async () => {
    const listRes = await api('GET', '/cli-agents');
    expect(listRes.status).toBe(200);
    let agents = z.array(CliAgentViewSchema).parse(listRes.json);

    let targetId = agents.find((a) => a.type === 'CLAUDE_CLI')?.id;
    if (!targetId) {
      const created = await prisma.cliAgent.create({
        data: {
          tenantId: LOCAL_TENANT_ID,
          type: 'CLAUDE_CLI',
          binPath: FAKE_CLAUDE_PATH,
          isDefault: true,
          authMode: 'subscription_login',
        },
      });
      targetId = created.id;
    }

    const patchedRes = await api('PATCH', `/cli-agents/${targetId}`, {
      binPath: FAKE_CLAUDE_PATH,
      isDefault: true,
      authMode: 'subscription_login',
    });
    expect(patchedRes.status).toBe(200);
    const patched = CliAgentViewSchema.parse(patchedRes.json);
    expect(patched.binPath).toBe(FAKE_CLAUDE_PATH);
    expect(patched.lastCheckOk).toBeNull();
    fakeAgentId = patched.id;

    const checkRes = await api('POST', `/cli-agents/${fakeAgentId}/check`, {});
    expect(checkRes.status).toBe(200);
    const checked = CliAgentCheckResultSchema.parse(checkRes.json);
    expect(checked.ok).toBe(true);
    expect(checked.version).toBe('2.1.330-fake');

    agents = z.array(CliAgentViewSchema).parse((await api('GET', '/cli-agents')).json);
    expect(agents.find((a) => a.id === fakeAgentId)?.version).toBe('2.1.330-fake');
  });

  it('POST /agent-jobs (CREATE_ROUTINE) + пустой профиль (без --model) + usage reported + очищенный env + --resume на втором сообщении', async () => {
    const socket = await connectSocket();
    const statuses: AgentJobStatus[] = [];
    const realtimeMsgs: unknown[] = [];

    try {
      const createRes = await api('POST', '/agent-jobs', {
        kind: 'CREATE_ROUTINE',
        folderId: INBOX_FOLDER_ID,
        text: 'Создай тестовую рутину [scenario:write_file] [write:docs/agent-note.md] [cost:0.0075]',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      });
      expect(createRes.status).toBe(201);
      const job = AgentJobViewSchema.parse(createRes.json);
      expect(job.prompt.routineId).toBeDefined();
      if (!job.worktreeId || !job.prompt.routineId) throw new Error('missing worktreeId/routineId');

      await new Promise<void>((resolve) => {
        socket.emit('subscribe', { room: `job:${job.id}` }, () => resolve());
      });
      socket.on('agent.job.status', (env: { data: { status: AgentJobStatus } }) => {
        statuses.push(env.data.status);
      });
      socket.on('agent.message', (env: { data: unknown }) => {
        realtimeMsgs.push(env.data);
      });

      // Ждём завершения первого запуска
      await waitUntil(async () => {
        const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
        return cur.status === 'READY_FOR_REVIEW' || cur.status === 'FAILED';
      });

      const completed = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
      expect(completed.status).toBe('READY_FOR_REVIEW');
      expect(completed.cliSessionId).toBeTruthy();

      // DRAFT рутина создана и привязана к задаче
      const routineDetail = RoutineDetailSchema.parse(
        (await api('GET', `/routines/${job.prompt.routineId}`)).json,
      );
      expect(routineDetail.routine.status).toBe('DRAFT');
      expect(routineDetail.routine.worktreeJobId).toBe(job.id);

      // Проверяем .elsync/mcp.json, .elsync/job.json и отсутствие .elsync/ в git diff
      const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });
      expect(existsSync(path.join(wt.path, '.elsync/mcp.json'))).toBe(true);
      expect(existsSync(path.join(wt.path, '.elsync/job.json'))).toBe(true);
      const mcpConfig = JSON.parse(
        await readFile(path.join(wt.path, '.elsync/mcp.json'), 'utf8'),
      ) as {
        mcpServers: { elsync: { command: string; args: string[]; env: Record<string, string> } };
      };
      expect(mcpConfig.mcpServers.elsync.command).toBe('node');
      expect(mcpConfig.mcpServers.elsync.args[0]).toBe(
        path.join(repoDir, 'apps', 'server', 'dist', 'mcp', 'stdio', 'main.js'),
      );
      expect(mcpConfig.mcpServers.elsync.env['ELSYNC_API_URL']).toBe(baseHttp);
      expect(mcpConfig.mcpServers.elsync.env['ELSYNC_JOB_TOKEN']).toBeTruthy();

      // Токен MCP отозван после завершения
      const tokensAfterRun1 = await prisma.mcpAccessToken.findMany({
        where: { tenantId: LOCAL_TENANT_ID, jobId: job.id },
      });
      expect(tokensAfterRun1).toHaveLength(1);
      expect(tokensAfterRun1[0]?.revokedAt).not.toBeNull();

      // Diff содержит docs/agent-note.md, но НЕ .elsync/*
      const diffRes = await api('GET', `/agent-jobs/${job.id}/diff`);
      expect(diffRes.status, JSON.stringify(diffRes.json)).toBe(200);
      const diff = WorktreeDiffSchema.parse(diffRes.json);
      expect(diff.files.some((f) => f.path === 'docs/agent-note.md')).toBe(true);
      expect(diff.files.some((f) => f.path.startsWith('.elsync'))).toBe(false);

      // Проверяем argv и envNames первого вызова
      const invocations1 = JSON.parse(
        await readFile(path.join(wt.path, '.elsync/fake-claude-invocations.json'), 'utf8'),
      ) as FakeClaudeInvocation[];
      expect(invocations1).toHaveLength(1);
      const inv1 = invocations1[0];
      if (!inv1) throw new Error('missing invocation 1');

      expect(inv1.argv).not.toContain('--model');
      expect(inv1.argv).not.toContain('--resume');
      expect(inv1.argv).toContain('--mcp-config');
      expect(inv1.argv).toContain('--append-system-prompt');
      expect(inv1.envNames).toEqual(
        expect.arrayContaining(['ELSYNC_API_URL', 'ELSYNC_JOB_TOKEN', 'HOME', 'PATH']),
      );
      expect(inv1.envNames).not.toContain('ELSYNC_MASTER_KEY');
      expect(inv1.envNames).not.toContain('DATABASE_URL');
      expect(inv1.envNames).not.toContain('REDIS_URL');
      expect(inv1.envNames).not.toContain('ANTHROPIC_API_KEY');

      // Проверяем TokenUsage (costSource = 'reported')
      const usages = await prisma.tokenUsage.findMany({
        where: { tenantId: LOCAL_TENANT_ID, agentJobId: job.id },
      });
      expect(usages).toHaveLength(1);
      expect(usages[0]).toMatchObject({
        provider: 'ANTHROPIC',
        source: 'claude_cli',
        costSource: 'reported',
        inputTokens: 150,
        outputTokens: 60,
        cacheReadTokens: 30,
        cacheWriteTokens: 20,
      });
      expect(Number(usages[0]?.costUsd)).toBeCloseTo(0.0075, 6);

      const summary = UsageSummaryResponseSchema.parse(
        (await api('GET', '/usage/summary?groupBy=provider')).json,
      );
      expect(summary.totalInputTokens).toBeGreaterThanOrEqual(150);

      // Второе сообщение по узлу → --resume <cliSessionId> и nodeKey
      const nodeId = randomUUID();
      const postMsgRes = await api('POST', `/agent-jobs/${job.id}/messages`, {
        text: 'Добавь обработку edge-case [scenario:unknown_events]',
        nodeId,
        inputMode: 'text',
      });
      expect(postMsgRes.status).toBe(200);
      const userMsg = AgentMessageSchema.parse(postMsgRes.json);
      expect(userMsg.nodeId).toBe(nodeId);
      expect(userMsg.role).toBe('user');

      await waitUntil(async () => {
        const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
        return cur.status === 'READY_FOR_REVIEW';
      });

      const afterResume = AgentJobViewSchema.parse(
        (await api('GET', `/agent-jobs/${job.id}`)).json,
      );
      expect(afterResume.nodeKey).toBe(nodeId);
      expect(afterResume.cliSessionId).toBe(completed.cliSessionId);

      const invocations2 = JSON.parse(
        await readFile(path.join(wt.path, '.elsync/fake-claude-invocations.json'), 'utf8'),
      ) as FakeClaudeInvocation[];
      expect(invocations2).toHaveLength(2);
      const inv2 = invocations2[1];
      if (!inv2) throw new Error('missing invocation 2');
      expect(inv2.resumeSessionId).toBe(completed.cliSessionId);
      const resumeIdx = inv2.argv.indexOf('--resume');
      expect(resumeIdx).toBeGreaterThan(-1);
      expect(inv2.argv[resumeIdx + 1]).toBe(completed.cliSessionId);

      // Сообщения ленты сохранены
      const allMsgs = z
        .array(AgentMessageSchema)
        .parse((await api('GET', `/agent-jobs/${job.id}/messages`)).json);
      expect(allMsgs.length).toBeGreaterThanOrEqual(4);
      expect(realtimeMsgs.length).toBeGreaterThanOrEqual(1);
      expect(statuses.length).toBeGreaterThanOrEqual(1);
    } finally {
      socket.disconnect();
    }
  });

  it('выбранная модель в профиле routine_build передаёт --model, а authMode=api_key передаёт ANTHROPIC_API_KEY', async () => {
    const secretMeta = await secrets.put(
      LOCAL_TENANT_ID,
      `cli_agent:test_key_${randomBytes(4).toString('hex')}`,
      'sk-ant-cli-test-secret-1234567890',
      { userId: '00000000-0000-4000-8000-000000000001' },
    );

    const patched = await api('PATCH', `/cli-agents/${fakeAgentId}`, {
      authMode: 'api_key',
      secretId: secretMeta.secretId,
    });
    expect(patched.status).toBe(200);

    await prisma.modelProfile.update({
      where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose: 'routine_build' } },
      data: {
        primary: {
          providerId: randomUUID(),
          modelId: 'claude-sonnet-4-5-selected',
        },
      },
    });

    try {
      const createRes = await api('POST', '/agent-jobs', {
        kind: 'ADD_SETTING',
        text: 'Добавь настройку с выбранной моделью',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      });
      expect(createRes.status).toBe(201);
      const job = AgentJobViewSchema.parse(createRes.json);
      if (!job.worktreeId) throw new Error('missing worktreeId');

      await waitUntil(async () => {
        const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
        return cur.status === 'READY_FOR_REVIEW' || cur.status === 'FAILED';
      });

      const finished = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
      expect(finished.status).toBe('READY_FOR_REVIEW');

      const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });
      const invocations = JSON.parse(
        await readFile(path.join(wt.path, '.elsync/fake-claude-invocations.json'), 'utf8'),
      ) as FakeClaudeInvocation[];
      const inv = invocations[0];
      if (!inv) throw new Error('missing invocation');

      const modelIdx = inv.argv.indexOf('--model');
      expect(modelIdx).toBeGreaterThan(-1);
      expect(inv.argv[modelIdx + 1]).toBe('claude-sonnet-4-5-selected');
      expect(inv.envNames).toContain('ANTHROPIC_API_KEY');
      expect(inv.envNames).not.toContain('ELSYNC_MASTER_KEY');
      expect(inv.envNames).not.toContain('DATABASE_URL');
    } finally {
      await api('PATCH', `/cli-agents/${fakeAgentId}`, {
        authMode: 'subscription_login',
        secretId: null,
      });
      await prisma.modelProfile.update({
        where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose: 'routine_build' } },
        data: { primary: Prisma.JsonNull },
      });
    }
  });

  it('таймаут убивает зависший процесс CLI (SIGTERM → SIGKILL), ставит FAILED и отзывает токен MCP', async () => {
    const prevTimeout = process.env['AGENT_JOB_TIMEOUT_MS'];
    const prevGrace = process.env['AGENT_JOB_KILL_GRACE_MS'];
    process.env['AGENT_JOB_TIMEOUT_MS'] = '200';
    process.env['AGENT_JOB_KILL_GRACE_MS'] = '150';

    try {
      const createRes = await api('POST', '/agent-jobs', {
        kind: 'ADD_SETTING',
        text: 'Зависшая задача [scenario:timeout] [ignore-sigterm]',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      });
      expect(createRes.status).toBe(201);
      const job = AgentJobViewSchema.parse(createRes.json);
      if (!job.worktreeId) throw new Error('missing worktreeId');

      await waitUntil(async () => {
        const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
        return cur.status === 'FAILED' || cur.status === 'READY_FOR_REVIEW';
      });

      const failed = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${job.id}`)).json);
      expect(failed.status).toBe('FAILED');
      expect(failed.error).toMatchObject({ code: 'AGENT_JOB_TIMEOUT' });

      const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });
      const invocations = JSON.parse(
        await readFile(path.join(wt.path, '.elsync/fake-claude-invocations.json'), 'utf8'),
      ) as FakeClaudeInvocation[];
      const spawnedPid = invocations[0]?.pid;
      expect(spawnedPid).toBeTypeOf('number');
      if (spawnedPid) {
        await waitUntil(async () => !isProcessAlive(spawnedPid), 3_000);
        expect(isProcessAlive(spawnedPid)).toBe(false);
      }

      const tokens = await prisma.mcpAccessToken.findMany({
        where: { tenantId: LOCAL_TENANT_ID, jobId: job.id },
      });
      expect(tokens).toHaveLength(1);
      expect(tokens[0]?.revokedAt).not.toBeNull();
    } finally {
      if (prevTimeout === undefined) {
        delete process.env['AGENT_JOB_TIMEOUT_MS'];
      } else {
        process.env['AGENT_JOB_TIMEOUT_MS'] = prevTimeout;
      }
      if (prevGrace === undefined) {
        delete process.env['AGENT_JOB_KILL_GRACE_MS'];
      } else {
        process.env['AGENT_JOB_KILL_GRACE_MS'] = prevGrace;
      }
    }
  });

  it('AuditLog содержит только записи с actorUserId или actorAgentJobId', async () => {
    const audits = await prisma.auditLog.findMany({ where: { tenantId: LOCAL_TENANT_ID } });
    expect(audits.length).toBeGreaterThan(0);
    expect(
      audits.every((entry) => entry.actorUserId !== null || entry.actorAgentJobId !== null),
    ).toBe(true);
  });
});
