import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AgentInstructionViewSchema,
  ChatMessageSchema,
  ChatThreadSchema,
  PostChatMessageResponseSchema,
} from '@elsync/shared';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AI_WORKER_FETCH } from '../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { MEMORY_COLLECTION } from '../src/memory/memory.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  type WorktreeCommandRunner,
} from '../src/worktrees/worktree.service.js';

const execFileAsync = promisify(execFile);
const FAKE_GEMINI_PATH = fileURLToPath(new URL('./fixtures/fake-gemini.mjs', import.meta.url));
const FAKE_AGY_PATH = fileURLToPath(new URL('./fixtures/fake-agy.mjs', import.meta.url));

interface FakeGeminiReport {
  argv: string[];
  envKeys: string[];
  approvalMode: string | null;
  model: string | null;
  prompt: string | null;
  settings: {
    serverNames: string[];
    command?: string;
    trust?: boolean;
    apiUrl?: string | null;
    jobTokenLength?: number;
  } | null;
  policy: string | null;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args]);
  return stdout.trim();
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Таймаут ожидания условия (${timeoutMs} мс)`);
}

async function readReport(dir: string): Promise<FakeGeminiReport> {
  return JSON.parse(
    await readFile(path.join(dir, '.elsync', 'fake-gemini-report.json'), 'utf8'),
  ) as FakeGeminiReport;
}

/**
 * V3-11c: Gemini CLI — второй CLI-оркестратор. Read-only чат (`--approval-mode plan`) и
 * инструкция в git worktree через настоящую очередь BullMQ: MCP-шлюз в `.gemini/settings.json`
 * (вне git), политика инструментов, разбор `stream-json` Gemini и учёт токенов.
 */
describe('V3-11c: Gemini CLI как CLI-оркестратор', () => {
  let app: INestApplication;
  let baseApi: string;
  let prisma: PrismaService;
  let tempRoot: string;
  let repoDir: string;
  const createdProviderIds: string[] = [];

  const mockCommandRunner: WorktreeCommandRunner = {
    async runGateStep() {
      return { ok: true, durationMs: 5 };
    },
  };
  const mockAiWorkerFetch: typeof fetch = async () => Response.json({ status: 'ok' });

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) throw new Error('Требуется Redis из elsync-dev');

    tempRoot = await realpath(await mkdtemp(path.join(tmpdir(), 'elsync-v3-11c-it-')));
    repoDir = path.join(tempRoot, 'repo');
    await mkdir(repoDir, { recursive: true });
    await execFileAsync('git', ['init', '-b', 'main', repoDir]);
    await git(repoDir, 'config', 'user.name', 'Elsync Test');
    await git(repoDir, 'config', 'user.email', 'test@elsync.local');
    await writeFile(path.join(repoDir, 'README.md'), '# elsync V3-11c test repo\n', 'utf8');
    await writeFile(path.join(repoDir, '.gitignore'), '.elsync/\n', 'utf8');
    await git(repoDir, 'add', '.');
    await git(repoDir, 'commit', '-m', 'chore: init');

    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('QDRANT_URL', inject('qdrantUrl'));
    vi.stubEnv('QDRANT_API_KEY', inject('qdrantApiKey'));
    vi.stubEnv('AI_WORKER_URL', 'http://ai-worker.test');
    vi.stubEnv('BULLMQ_PREFIX', `elsync_v3_11c_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_REPO_DIR', repoDir);
    vi.stubEnv('ELSYNC_WORKTREES_DIR', path.join(tempRoot, 'worktrees'));
    vi.stubEnv('ELSYNC_LOGS_DIR', path.join(tempRoot, 'logs'));
    vi.stubEnv('ELSYNC_MCP_BIN', path.join(tempRoot, 'mcp-main.js'));
    vi.stubEnv('ELSYNC_CLAUDE_HOME', path.join(tempRoot, 'home'));
    vi.stubEnv('ELSYNC_PREVIEW_IN_TESTING', '0');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AI_WORKER_FETCH)
      .useValue(mockAiWorkerFetch)
      .overrideProvider(MEMORY_COLLECTION)
      .useValue(`elsync_experience_v1_it_${Date.now()}_${randomBytes(3).toString('hex')}`)
      .overrideProvider(WORKTREE_COMMAND_RUNNER)
      .useValue(mockCommandRunner)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    const baseHttp = await app.getUrl();
    baseApi = `${baseHttp}/api/v1`;
    vi.stubEnv('ELSYNC_API_URL', baseHttp);
    prisma = app.get(PrismaService);

    await prisma.cliAgent.deleteMany({
      where: { tenantId: LOCAL_TENANT_ID, type: 'GEMINI_CLI', agentJobs: { none: {} } },
    });
    await prisma.cliAgent.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        type: 'GEMINI_CLI',
        binPath: FAKE_GEMINI_PATH,
        isDefault: false,
        authMode: 'subscription_login',
        lastCheckOk: true,
        lastCheckAt: new Date(),
      },
    });
    const compat = await prisma.aiProvider.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        type: 'OPENAI_COMPAT',
        name: 'V3-11c compat',
        baseUrl: 'http://compat.test/v1',
        enabled: true,
      },
    });
    createdProviderIds.push(compat.id);
  });

  afterAll(async () => {
    try {
      await prisma?.tokenUsage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentInstruction.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.chatMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.chatThread.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.mcpAccessToken.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentJob.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.worktree.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.cliAgent.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, agentJobs: { none: {} } },
      });
      if (createdProviderIds.length > 0) {
        await prisma?.aiProvider.deleteMany({ where: { id: { in: createdProviderIds } } });
      }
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

  it('Gemini CLI найден в списке CLI-агентов и отвечает в read-only чате (plan, без MCP)', async () => {
    const agents = z
      .array(z.object({ type: z.string(), binPath: z.string() }).passthrough())
      .parse((await api('GET', '/cli-agents')).json);
    expect(agents.some((a) => a.type === 'GEMINI_CLI' && a.binPath === FAKE_GEMINI_PATH)).toBe(
      true,
    );

    const thread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'Gemini CLI чат',
          target: { type: 'cli', agent: 'gemini_cli' },
        })
      ).json,
    );
    const posted = PostChatMessageResponseSchema.parse(
      (await api('POST', `/chat/threads/${thread.id}/messages`, { text: 'Что в README?' })).json,
    );
    expect(posted.reply?.status).toBe('QUEUED');

    let reply: z.infer<typeof ChatMessageSchema> | undefined;
    await waitUntil(async () => {
      const msgs = z
        .array(ChatMessageSchema)
        .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
      reply = msgs.find((m) => m.id === posted.reply?.id && m.status !== 'QUEUED');
      return reply !== undefined;
    });
    expect(reply?.status).toBe('COMPLETED');
    expect(reply?.content).toContain('Ответ от Gemini CLI');

    const usage = await prisma.tokenUsage.findUniqueOrThrow({
      where: { id: reply?.tokenUsageId ?? '' },
    });
    expect(usage).toMatchObject({
      provider: 'GEMINI',
      source: 'gemini_cli',
      modelId: 'gemini-2.5-pro',
      inputTokens: 400,
      outputTokens: 20,
      cacheReadTokens: 100,
      agentJobId: null,
      costSource: 'unknown',
    });

    const report = await readReport(repoDir);
    expect(report.approvalMode).toBe('plan');
    expect(report.argv).not.toContain('--policy');
    expect(report.argv).not.toContain('--allowed-mcp-server-names');
    expect(report.settings).toBeNull();
    expect(report.envKeys).not.toContain('ELSYNC_MASTER_KEY');
    expect(report.envKeys).not.toContain('DATABASE_URL');
    expect(report.envKeys).not.toContain('ELSYNC_JOB_TOKEN');
  });

  it('инструкция Gemini CLI: worktree, MCP-шлюз в .gemini/ вне git, политика, итог и токены', async () => {
    const thread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'Gemini CLI инструкция',
          target: { type: 'cli', agent: 'gemini_cli' },
        })
      ).json,
    );

    const created = await api('POST', '/agent-instructions', {
      scopeType: 'PROJECT',
      chatSessionId: thread.id,
      promptText: 'Добавь заметку в docs/',
      targetOrchestrator: 'gemini_cli',
      modelId: 'gemini-2.5-flash',
    });
    expect(created.status).toBe(201);
    const inst = AgentInstructionViewSchema.parse(created.json);
    expect(inst.targetOrchestrator).toBe('gemini_cli');

    await waitUntil(async () => {
      const cur = AgentInstructionViewSchema.parse(
        (await api('GET', `/agent-instructions/${inst.id}`)).json,
      );
      return cur.status === 'DEMO_READY' || cur.status === 'FAILED';
    });
    const done = AgentInstructionViewSchema.parse(
      (await api('GET', `/agent-instructions/${inst.id}`)).json,
    );
    expect(done.status).toBe('DEMO_READY');

    // Карточка в ленте называет адресата вместе с моделью.
    const msgs = z
      .array(ChatMessageSchema)
      .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
    const card = msgs.find((m) =>
      (m.cards ?? []).some((c) => c.type === 'agent_instruction' && c.instructionId === inst.id),
    );
    expect(card?.content).toContain('gemini_cli · gemini-2.5-flash');

    const row = await prisma.agentInstruction.findUniqueOrThrow({ where: { id: inst.id } });
    const worktreePath = row.worktreePath ?? '';
    expect(worktreePath).not.toBe('');
    const report = await readReport(worktreePath);
    expect(report.approvalMode).toBe('auto_edit');
    expect(report.model).toBe('gemini-2.5-flash');
    expect(report.argv).toContain('--skip-trust');
    expect(report.argv.slice(report.argv.indexOf('--allowed-mcp-server-names'))[1]).toBe('elsync');
    expect(report.prompt).toContain('Path-allowlist для CHAT_FILE_WRITE');
    expect(report.prompt).toContain('Добавь заметку в docs/');
    expect(report.settings).toMatchObject({
      serverNames: ['elsync'],
      command: 'node',
      trust: true,
    });
    expect(report.settings?.jobTokenLength ?? 0).toBeGreaterThan(20);
    expect(report.policy).toContain('"git push"');
    expect(report.policy).toContain('decision = "allow"');
    expect(report.envKeys).not.toContain('ELSYNC_MASTER_KEY');
    expect(report.envKeys).not.toContain('DATABASE_URL');

    // `.gemini/` с JOB-токеном не попадает в git worktree, коммит агента — попадает.
    await expect(git(worktreePath, 'check-ignore', '.gemini/settings.json')).resolves.toBe(
      '.gemini/settings.json',
    );
    expect(await git(worktreePath, 'status', '--porcelain')).toBe('');
    expect(await git(worktreePath, 'log', '-1', '--format=%s')).toBe('docs: gemini note');

    const job = await prisma.agentJob.findUniqueOrThrow({ where: { id: inst.agentJobId ?? '' } });
    expect(job.cliSessionId).toBe('fake-gemini-session');
    expect(job.summary).toBe('Создаю заметку. Заметка добавлена.');
    const usage = await prisma.tokenUsage.findFirstOrThrow({
      where: { tenantId: LOCAL_TENANT_ID, agentJobId: job.id },
    });
    expect(usage).toMatchObject({
      provider: 'GEMINI',
      source: 'gemini_cli',
      modelId: 'gemini-2.5-flash',
      tier: 3,
      agentInstructionId: inst.id,
    });
  });

  it('локальная модель для CLI: только Claude CLI и только LM Studio / Ollama', async () => {
    const compatId = createdProviderIds[0] ?? '';
    const viaGemini = await api('POST', '/agent-instructions', {
      scopeType: 'PROJECT',
      promptText: 'x',
      targetOrchestrator: 'gemini_cli',
      modelId: 'qwen',
      localProviderId: compatId,
    });
    expect(viaGemini.status).toBe(400);

    const viaCompat = await api('POST', '/agent-instructions', {
      scopeType: 'PROJECT',
      promptText: 'x',
      targetOrchestrator: 'claude_cli',
      modelId: 'gpt-x',
      localProviderId: compatId,
    });
    expect(viaCompat.status).toBe(400);
    expect(viaCompat.json).toMatchObject({ error: { code: 'LOCAL_PROVIDER_INVALID' } });
  });

  it('Antigravity CLI (agy): read-only чат и инструкция worktree (.agents/mcp_config.json вне git)', async () => {
    const geminiRow = await prisma.cliAgent.findFirstOrThrow({
      where: { tenantId: LOCAL_TENANT_ID, type: 'GEMINI_CLI' },
    });
    const patched = await api('PATCH', `/cli-agents/${geminiRow.id}`, {
      binPath: FAKE_AGY_PATH,
    });
    expect(patched.status).toBe(200);

    const cliModels = z
      .array(z.object({ id: z.string(), displayName: z.string().optional() }))
      .parse((await api('GET', `/cli-agents/${geminiRow.id}/models`)).json);
    expect(cliModels).toEqual([
      { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' },
      { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)' },
      { id: 'gemini-pro-orchestrator-neon', displayName: 'Orchestrator (Neon)' },
    ]);

    const thread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'Antigravity CLI чат',
          target: { type: 'cli', agent: 'gemini_cli', modelId: 'gemini-4-carbon-medium' },
        })
      ).json,
    );
    const posted = PostChatMessageResponseSchema.parse(
      (await api('POST', `/chat/threads/${thread.id}/messages`, { text: 'Проверка agy' })).json,
    );
    let reply: z.infer<typeof ChatMessageSchema> | undefined;
    await waitUntil(async () => {
      const msgs = z
        .array(ChatMessageSchema)
        .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
      reply = msgs.find((m) => m.id === posted.reply?.id && m.status !== 'QUEUED');
      return reply !== undefined;
    });
    expect(reply?.status).toBe('COMPLETED');
    expect(reply?.content).toContain('Ответ от Antigravity CLI (agy)');

    const chatReport = JSON.parse(
      await readFile(path.join(repoDir, '.elsync', 'fake-agy-report.json'), 'utf8'),
    ) as {
      mode: string | null;
      model: string | null;
      mcpConfig: unknown;
      sessionSettings: { permissions: { deny: string[] } };
    };
    expect(chatReport.mode).toBeNull();
    expect(chatReport.model).toBe('gemini-4-carbon-medium');
    expect(chatReport.mcpConfig).toBeNull();
    expect(chatReport.sessionSettings.permissions.deny).toContain('command(*)');
    expect(chatReport.sessionSettings.permissions.deny).toContain('write_file(*)');

    const created = await api('POST', '/agent-instructions', {
      scopeType: 'PROJECT',
      chatSessionId: thread.id,
      promptText: 'Добавь заметку через agy',
      targetOrchestrator: 'gemini_cli',
      modelId: 'gemini-4-carbon-medium',
    });
    expect(created.status).toBe(201);
    const inst = AgentInstructionViewSchema.parse(created.json);

    await waitUntil(async () => {
      const cur = AgentInstructionViewSchema.parse(
        (await api('GET', `/agent-instructions/${inst.id}`)).json,
      );
      return cur.status === 'DEMO_READY' || cur.status === 'FAILED';
    });
    const done = AgentInstructionViewSchema.parse(
      (await api('GET', `/agent-instructions/${inst.id}`)).json,
    );
    expect(done.status).toBe('DEMO_READY');

    const row = await prisma.agentInstruction.findUniqueOrThrow({ where: { id: inst.id } });
    const wtPath = row.worktreePath ?? '';
    const wtReport = JSON.parse(
      await readFile(path.join(wtPath, '.elsync', 'fake-agy-report.json'), 'utf8'),
    ) as {
      mode: string | null;
      model: string | null;
      mcpConfig: { serverNames: string[]; jobTokenLength: number } | null;
      sessionSettings: { permissions: { allow: string[]; deny: string[] } };
    };
    expect(wtReport.mode).toBe('accept-edits');
    expect(wtReport.model).toBe('gemini-4-carbon-medium');
    expect(wtReport.mcpConfig?.serverNames).toEqual(['elsync']);
    expect(wtReport.mcpConfig?.jobTokenLength ?? 0).toBeGreaterThan(20);
    expect(wtReport.sessionSettings.permissions.allow).toContain('mcp(elsync/*)');
    expect(wtReport.sessionSettings.permissions.deny).toContain('command(git push)');

    await expect(git(wtPath, 'check-ignore', '.agents/mcp_config.json')).resolves.toBe(
      '.agents/mcp_config.json',
    );
    expect(await git(wtPath, 'status', '--porcelain')).toBe('');
    expect(await git(wtPath, 'log', '-1', '--format=%s')).toBe('docs: agy note');
  });
});
