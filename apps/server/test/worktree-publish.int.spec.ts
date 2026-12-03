import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AgentGatesResultSchema,
  AgentJobViewSchema,
  AiProviderSchema,
  ChatMessageSchema,
  type ChatMessage,
  ChatThreadSchema,
  ExperienceSearchResponseSchema,
  ModelPriceViewSchema,
  ModelProfileSchema,
  PostChatMessageResponseSchema,
  ProviderCheckResponseSchema,
  ProviderModelInfoSchema,
  PublishAgentJobResponseSchema,
  RebaseAgentJobResponseSchema,
  RoutineDetailSchema,
  UsageSummaryResponseSchema,
  WorktreeDiffSchema,
} from '@elsync/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { AI_WORKER_FETCH } from '../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { INBOX_FOLDER_ID, LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { EMBEDDING_DIM, MemoryService } from '../src/memory/memory.service.js';
import { LLM_HTTP_FETCH, LlmGatewayService } from '../src/usage/llm-gateway.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  WorktreeService,
  type WorktreeCommandRunner,
} from '../src/worktrees/worktree.service.js';

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args]);
  return stdout.trim();
}

function deterministicVec(seed: number): number[] {
  const vec = Array.from({ length: EMBEDDING_DIM }, (_, i) => (i === seed % EMBEDDING_DIM ? 1 : 0));
  return vec;
}

describe('Worktree, гейты, публикация, LlmGateway, модели/учёт и Чат CHAT_ONLY (T08a)', () => {
  let app: INestApplication;
  let baseApi: string;
  let prisma: PrismaService;
  let worktrees: WorktreeService;
  let llmGateway: LlmGatewayService;
  let memory: MemoryService;

  let tempRoot: string;
  let repoDir: string;
  let worktreesDir: string;

  let failPostMergeBuild = false;
  const capturedLlmCalls: Array<{ url: string; body: unknown }> = [];
  let llmResponder: (url: string, init?: RequestInit) => Promise<Response>;

  const mockCommandRunner: WorktreeCommandRunner = {
    async runGateStep({ context }) {
      if (context === 'post_merge' && failPostMergeBuild) {
        return { ok: false, durationMs: 12, message: 'Simulated post-merge tsc error' };
      }
      return { ok: true, durationMs: 5 };
    },
  };

  beforeAll(async () => {
    const qdrantUrl = inject('qdrantUrl');
    const qdrantApiKey = inject('qdrantApiKey');
    const redisUrl = inject('redisUrl');
    if (!qdrantUrl || !redisUrl) {
      throw new Error('Требуются Qdrant и Redis из elsync-dev');
    }

    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-t08a-'));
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
    vi.stubEnv('QDRANT_URL', qdrantUrl);
    vi.stubEnv('QDRANT_API_KEY', qdrantApiKey ?? '');
    vi.stubEnv('AI_WORKER_URL', 'http://127.0.0.1:18001');
    vi.stubEnv('BULLMQ_PREFIX', `elsync_t08a_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_REPO_DIR', repoDir);
    vi.stubEnv('ELSYNC_WORKTREES_DIR', worktreesDir);

    const mockAiWorkerFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
      }
      const req = JSON.parse(String(init?.body)) as { texts: string[] };
      return new Response(
        JSON.stringify({
          vectors: req.texts.map((t, idx) => deterministicVec(t.length + idx)),
          model: 'intfloat/multilingual-e5-base',
          dim: EMBEDDING_DIM,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const mockLlmFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      capturedLlmCalls.push({ url, body: parsedBody });
      return llmResponder(url, init);
    };

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AI_WORKER_FETCH)
      .useValue(mockAiWorkerFetch)
      .overrideProvider(LLM_HTTP_FETCH)
      .useValue(mockLlmFetch)
      .overrideProvider(WORKTREE_COMMAND_RUNNER)
      .useValue(mockCommandRunner)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseApi = `${await app.getUrl()}/api/v1`;

    prisma = app.get(PrismaService);
    worktrees = app.get(WorktreeService);
    llmGateway = app.get(LlmGatewayService);
    memory = app.get(MemoryService);

    await memory.ensureCollection();
  });

  beforeEach(() => {
    failPostMergeBuild = false;
    capturedLlmCalls.length = 0;
  });

  afterAll(async () => {
    try {
      await prisma?.chatMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.chatThread.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.userInputRequest.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentJob.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.worktree.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.tokenUsage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.modelProfile.updateMany({
        where: { tenantId: LOCAL_TENANT_ID, purpose: 'element_runtime' },
        data: { primary: Prisma.JsonNull, fallbacks: [] },
      });
      await prisma?.modelPrice.deleteMany({});
      await prisma?.workflowRun.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.nodeInstance.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.triggerState.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.workflow.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.aiProvider.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
      if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
    }
  });

  /** V3-18: дождаться финальной реплики ассистента (COMPLETED | FAILED) после chat_realtime. */
  async function waitChatReply(threadId: string, replyId: string): Promise<ChatMessage> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const list = z
        .array(ChatMessageSchema)
        .parse((await api('GET', `/chat/threads/${threadId}/messages`)).json);
      const found = list.find((m) => m.id === replyId);
      if (found && found.status !== 'QUEUED') return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`ответ ${replyId} не завершился`);
  }

  async function api(method: string, route: string, body?: unknown) {
    const res = await fetch(`${baseApi}${route}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : null };
  }

  it('worktree вне репо, блокировка outside-allowlist до CONFIRM, блок секретов и allowlist CHAT_FILE_WRITE', async () => {
    // 1) Узел worktree V3 (`CREATE_NODE` -> ветка `feat/node-*`, allowlist `nodes/**`)
    const job1 = await worktrees.createWorktreeForJob(
      LOCAL_TENANT_ID,
      {
        kind: 'CREATE_NODE',
        nodeKind: 'ACTION',
        text: 'Allowlist test node',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      },
      { slugHint: 'allowlist-check' },
    );
    if (!job1.worktreeId) throw new Error('missing worktreeId');
    const wt1 = await prisma.worktree.findUniqueOrThrow({ where: { id: job1.worktreeId } });
    expect(wt1.branch).toMatch(/^feat\/node-allowlist-check/);
    expect(wt1.path.startsWith(worktreesDir)).toBe(true);
    expect(wt1.path.startsWith(repoDir + path.sep)).toBe(false);

    // Правка файла вне allowlist (`apps/server/src/outside.ts`) + допустимого файла (`nodes/**`)
    await mkdir(path.join(wt1.path, 'apps/server/src/nodes/actions/demo'), {
      recursive: true,
    });
    await writeFile(
      path.join(wt1.path, 'apps/server/src/nodes/actions/demo/handler.ts'),
      'export const ok = 1;\n',
    );
    await writeFile(path.join(wt1.path, 'apps/server/src/outside.ts'), 'export const x = 1;\n');

    const diff1 = WorktreeDiffSchema.parse((await api('GET', `/agent-jobs/${job1.id}/diff`)).json);
    expect(diff1.files.find((f) => f.path === 'apps/server/src/outside.ts')?.outsideAllowlist).toBe(
      true,
    );

    const gates1 = AgentGatesResultSchema.parse(
      (await api('POST', `/agent-jobs/${job1.id}/gates`, {})).json,
    );
    expect(gates1.allowlist.ok).toBe(false);
    expect(gates1.allowlist.violations).toContain('apps/server/src/outside.ts');

    // Публикация заблокирована, пока CONFIRM не подтверждён
    const blockedPub = await api('POST', `/agent-jobs/${job1.id}/publish`, {});
    expect(blockedPub.status).toBe(409);

    // Подтверждаем карточку CONFIRM
    await prisma.userInputRequest.updateMany({
      where: { tenantId: LOCAL_TENANT_ID, jobId: job1.id, kind: 'CONFIRM', status: 'PENDING' },
      data: {
        status: 'ANSWERED',
        answer: { requestId: randomUUID(), confirmed: true },
        answeredAt: new Date(),
      },
    });

    const gatesConfirmed = AgentGatesResultSchema.parse(
      (await api('POST', `/agent-jobs/${job1.id}/gates`, {})).json,
    );
    expect(gatesConfirmed.allowlist.ok).toBe(true);

    // Сканер секретов блокирует дифф с sk-ant-...
    await writeFile(
      path.join(wt1.path, 'apps/server/src/nodes/actions/demo/handler.ts'),
      'export const leaked = "sk-ant-api03-secretvalue1234567890";\n',
    );
    const blockedSecret = await api('POST', `/agent-jobs/${job1.id}/publish`, {});
    expect(blockedSecret.status).toBe(409);
    expect((blockedSecret.json as { error?: { code?: string } }).error?.code).toBe(
      'PUBLISH_SECRET_DETECTED',
    );

    await api('POST', `/agent-jobs/${job1.id}/discard`, {});

    // 2) Проверка CHAT_FILE_WRITE allowlist: пропускает docs/** и блокирует apps/**
    const thread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'File write test',
          mode: 'FILE_WRITE',
          target: { type: 'cli', agent: 'claude_cli' },
        })
      ).json,
    );
    const jobChat = await worktrees.createWorktreeForJob(
      LOCAL_TENANT_ID,
      {
        kind: 'CHAT_FILE_WRITE',
        text: 'Create docs file',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
        chatThreadId: thread.id,
      },
      { slugHint: 'chat-docs' },
    );
    if (!jobChat.worktreeId) throw new Error('missing worktreeId');
    const wtChat = await prisma.worktree.findUniqueOrThrow({ where: { id: jobChat.worktreeId } });
    await mkdir(path.join(wtChat.path, 'docs'), { recursive: true });
    await writeFile(path.join(wtChat.path, 'docs/note.md'), '# Note\n');
    const chatDiffOk = WorktreeDiffSchema.parse(
      (await api('GET', `/agent-jobs/${jobChat.id}/diff`)).json,
    );
    expect(chatDiffOk.files.find((f) => f.path === 'docs/note.md')?.outsideAllowlist).toBe(false);

    await mkdir(path.join(wtChat.path, 'apps'), { recursive: true });
    await writeFile(path.join(wtChat.path, 'apps/blocked.ts'), 'export const b = 1;\n');
    const chatDiffBlocked = WorktreeDiffSchema.parse(
      (await api('GET', `/agent-jobs/${jobChat.id}/diff`)).json,
    );
    expect(chatDiffBlocked.files.find((f) => f.path === 'apps/blocked.ts')?.outsideAllowlist).toBe(
      true,
    );
    await api('POST', `/agent-jobs/${jobChat.id}/discard`, {});
  });

  it('publish рутины → --no-ff merge в main, SKILL.md по §10.8, точки в Qdrant, cleanup; откат при поломке сборки main', async () => {
    const created = RoutineDetailSchema.parse(
      (await api('POST', '/routines', { folderId: INBOX_FOLDER_ID, name: 'Demo Publish Routine' }))
        .json,
    );
    const routineId = created.routine.id;
    const srcId = randomUUID();
    const bwId = randomUUID();
    const dstId = randomUUID();

    const savedDraft = await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'local.folder.source',
          elementVersion: '1.0.0',
          label: 'Src',
          config: { path: '/tmp/in' },
          contextMode: 'result_only',
          status: 'DEMO',
          approved: false,
          position: { x: 0, y: 0 },
        },
        {
          id: bwId,
          elementKey: 'image.grayscale',
          elementVersion: '1.0.0',
          label: 'BW',
          config: { provider: 'local' },
          contextMode: 'result_only',
          status: 'DEMO',
          approved: false,
          position: { x: 200, y: 0 },
        },
        {
          id: dstId,
          elementKey: 'local.folder.receiver',
          elementVersion: '1.0.0',
          label: 'Dst',
          config: { path: '/tmp/out' },
          contextMode: 'result_only',
          status: 'DEMO',
          approved: true,
          position: { x: 400, y: 0 },
        },
      ],
      edges: [
        { id: randomUUID(), from: srcId, to: bwId },
        { id: randomUUID(), from: bwId, to: dstId },
      ],
      triggers: [],
    });
    expect(savedDraft.status, JSON.stringify(savedDraft.json)).toBe(200);

    const job = AgentJobViewSchema.parse(
      await worktrees.createWorktreeForJob(
        LOCAL_TENANT_ID,
        {
          kind: 'CREATE_WORKFLOW',
          folderId: INBOX_FOLDER_ID,
          workflowId: routineId,
          routineId,
          text: 'Сделай сценарий конвертации фото в ч/б',
          inputMode: 'text',
          model: { agent: 'claude_cli' },
        },
        { slugHint: 'bw-publish' },
      ),
    );
    if (!job.worktreeId) throw new Error('missing worktreeId');
    const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job.worktreeId } });
    expect(wt.branch).toMatch(/^feat\/workflow-bw-publish/);
    await mkdir(path.join(wt.path, 'apps/server/src/nodes/actions/bw'), { recursive: true });
    await writeFile(
      path.join(wt.path, 'apps/server/src/nodes/actions/bw/handler.ts'),
      'export const bw = true;\n',
    );

    // Пока не все узлы approved — publish блокируется
    const blockedUnapproved = await api('POST', `/agent-jobs/${job.id}/publish`, {});
    expect(blockedUnapproved.status).toBe(409);

    // Нажимаем Done на оставшихся узлах
    expect((await api('POST', `/agent-jobs/${job.id}/nodes/${srcId}/approve`, {})).status).toBe(
      200,
    );
    expect((await api('POST', `/agent-jobs/${job.id}/nodes/${bwId}/approve`, {})).status).toBe(200);

    const published = PublishAgentJobResponseSchema.parse(
      (await api('POST', `/agent-jobs/${job.id}/publish`, {})).json,
    );
    expect(published.status).toBe('PUBLISHED');
    expect(published.skillPath).toMatch(/^\.claude\/skills\/workflows\/.*\/SKILL\.md$/);

    // Merge commit в main + SKILL.md в .claude/skills/workflows/<slug>/ + cleanup worktree и ветки
    const logOut = await git(repoDir, 'log', '-n', '3', '--oneline');
    expect(logOut).toContain('feat(workflow): Demo Publish Routine');
    expect(logOut).toContain('chore(skills): workflow');
    if (!published.skillPath) throw new Error('missing skillPath');
    const skillContent = await readFile(path.join(repoDir, published.skillPath), 'utf8');
    expect(skillContent).toContain('# Demo Publish Routine');
    expect(skillContent).toContain(
      'local.folder.trigger → image.grayscale.action → local.folder.destination',
    );
    expect(existsSync(wt.path)).toBe(false);

    // Точки индексированы в Qdrant (ищем по тексту и namespace рутины)
    const hits = await memory.searchByText({
      tenantId: LOCAL_TENANT_ID,
      namespace: `routine:${routineId}`,
      query: 'Сделай рутину конвертации фото в ч/б',
      limit: 5,
      scoreThreshold: -1,
    });
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.every((h) => h.payload.ref.routineId === routineId)).toBe(true);

    // REST GET /api/v1/memory/experience (векторный поиск + фильтр tenant)
    const expRes = ExperienceSearchResponseSchema.parse(
      (
        await api(
          'GET',
          `/memory/experience?query=${encodeURIComponent('Сделай рутину конвертации фото в ч/б')}&limit=20`,
        )
      ).json,
    );
    expect(expRes.mode).toBe('vector');
    expect(expRes.hits.some((h) => h.payload.title === 'Demo Publish Routine')).toBe(true);
    expect(expRes.hits.every((h) => h.payload.tenant_id === LOCAL_TENANT_ID)).toBe(true);

    // Сценарий с поломкой сборки main после merge → авто-revert + Alert
    const detail = RoutineDetailSchema.parse((await api('GET', `/routines/${routineId}`)).json);
    const pubVerId = detail.publishedVersion?.id;
    if (!pubVerId) throw new Error('missing publishedVersion');
    const dummyRun = await prisma.workflowRun.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowId: routineId,
        workflowVersionId: pubVerId,
        status: 'RUNNING',
        target: 'MAIN',
        triggerType: 'MANUAL',
        priority: 1,
        origin: {
          tenantId: LOCAL_TENANT_ID,
          namespace: `routine:${routineId}`,
          runId: randomUUID(),
          sourceType: 'manual',
          triggeredAt: new Date().toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
    const dummyItem = await prisma.workflowRunItem.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowRunId: dummyRun.id,
        itemKey: 'k1',
        label: 'k1',
        status: 'FAILED',
      },
    });
    const dummyNode = await prisma.nodeInstance.findFirstOrThrow({
      where: { workflowVersionId: pubVerId, nodeKey: srcId },
    });
    await prisma.workflowRunStep.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowRunId: dummyRun.id,
        runItemId: dummyItem.id,
        nodeInstanceId: dummyNode.id,
        nodeKey: srcId,
        status: 'FAILED',
      },
    });

    const brokenJob = await worktrees.createWorktreeForJob(
      LOCAL_TENANT_ID,
      {
        kind: 'EDIT_WORKFLOW',
        workflowId: routineId,
        text: 'Break main build on purpose',
        inputMode: 'text',
        model: { agent: 'claude_cli' },
      },
      { slugHint: 'broken-main' },
    );
    if (!brokenJob.worktreeId) throw new Error('missing worktreeId');
    const brokenWt = await prisma.worktree.findUniqueOrThrow({
      where: { id: brokenJob.worktreeId },
    });
    await mkdir(path.join(brokenWt.path, 'apps/server/src/nodes/actions/bw'), { recursive: true });
    await writeFile(
      path.join(brokenWt.path, 'apps/server/src/nodes/actions/bw/broken.ts'),
      'bad\n',
    );

    failPostMergeBuild = true;
    const failedPub = await api('POST', `/agent-jobs/${brokenJob.id}/publish`, {});
    expect(failedPub.status).toBe(500);
    const logAfterRevert = await git(repoDir, 'log', '-n', '3', '--oneline');
    expect(logAfterRevert).toContain('Revert');
    const alerts = await prisma.alert.findMany({
      where: { tenantId: LOCAL_TENANT_ID, workflowId: routineId },
    });
    expect(alerts.length).toBeGreaterThanOrEqual(1);

    await api('POST', `/agent-jobs/${brokenJob.id}/discard`, {});

    // Отставание ветки от main (behindMainCount) + POST /agent-jobs/:id/rebase (§18)
    failPostMergeBuild = false;
    const lagJob = AgentJobViewSchema.parse(
      await worktrees.createWorktreeForJob(
        LOCAL_TENANT_ID,
        {
          kind: 'EDIT_WORKFLOW',
          workflowId: routineId,
          text: 'Rebase behind main',
          inputMode: 'text',
          model: { agent: 'claude_cli' },
        },
        { slugHint: 'lag-rebase' },
      ),
    );
    if (!lagJob.worktreeId) throw new Error('missing worktreeId');
    const lagWt = await prisma.worktree.findUniqueOrThrow({ where: { id: lagJob.worktreeId } });
    await mkdir(path.join(lagWt.path, 'apps/server/src/nodes/actions/bw'), { recursive: true });
    await writeFile(
      path.join(lagWt.path, 'apps/server/src/nodes/actions/bw/extra.ts'),
      'export const extra = 1;\n',
    );
    await writeFile(path.join(repoDir, 'CHANGELOG.md'), 'upstream commit\n');
    await git(repoDir, 'add', 'CHANGELOG.md');
    await git(repoDir, 'commit', '-m', 'chore: upstream main commit');

    const diffBeforeRebase = WorktreeDiffSchema.parse(
      (await api('GET', `/agent-jobs/${lagJob.id}/diff`)).json,
    );
    expect(diffBeforeRebase.behindMainCount).toBe(1);

    const rebased = RebaseAgentJobResponseSchema.parse(
      (await api('POST', `/agent-jobs/${lagJob.id}/rebase`, {})).json,
    );
    expect(rebased.behindMainCount).toBe(0);
    expect(rebased.gates.build.ok).toBe(true);

    await api('POST', `/agent-jobs/${lagJob.id}/discard`, {});
  });

  it('LlmGateway fallback (429/5xx/refusal), ModelPrice computed vs unknown, ModelProfile валидация, usage/summary и CHAT_ONLY', async () => {
    const anthropicProvider = AiProviderSchema.parse(
      (
        await api('POST', '/providers', {
          type: 'ANTHROPIC',
          name: 'Claude Primary',
          apiKey: 'sk-ant-test-key-1234567890',
        })
      ).json,
    );
    const ollamaProvider = AiProviderSchema.parse(
      (
        await api('POST', '/providers', {
          type: 'OLLAMA',
          name: 'Local Ollama',
          baseUrl: 'http://127.0.0.1:11434',
        })
      ).json,
    );

    // Моки /models и /check
    llmResponder = async (url) => {
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'claude-sonnet-test', display_name: 'Claude Sonnet Test' },
              { id: 'claude-haiku-test', display_name: 'Claude Haiku Test' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }), {
          status: 200,
        });
      }
      return new Response('not mocked', { status: 404 });
    };

    const modelsA = z
      .array(ProviderModelInfoSchema)
      .parse((await api('GET', `/providers/${anthropicProvider.id}/models`)).json);
    expect(modelsA.map((m) => m.id)).toContain('claude-sonnet-test');

    const checkRes = ProviderCheckResponseSchema.parse(
      (await api('POST', `/providers/${anthropicProvider.id}/check`, {})).json,
    );
    expect(checkRes.ok).toBe(true);

    // Отклоняем modelId, которого нет в списке провайдера
    const badProfile = await api('PUT', '/model-profiles/element_runtime', {
      primary: { providerId: anthropicProvider.id, modelId: 'non-existent-model' },
      fallbacks: [],
    });
    expect(badProfile.status).toBe(400);

    // Сохраняем корректный профиль: primary -> fallback
    const okProfile = ModelProfileSchema.parse(
      (
        await api('PUT', '/model-profiles/element_runtime', {
          primary: { providerId: anthropicProvider.id, modelId: 'claude-sonnet-test' },
          fallbacks: [{ providerId: anthropicProvider.id, modelId: 'claude-haiku-test' }],
        })
      ).json,
    );
    expect(okProfile.primary?.modelId).toBe('claude-sonnet-test');

    // Fallback при 429, 500, refusal
    for (const failMode of ['429', '500', 'refusal'] as const) {
      let attempt = 0;
      llmResponder = async () => {
        attempt++;
        if (attempt === 1) {
          if (failMode === '429') return new Response('rate limit', { status: 429 });
          if (failMode === '500') return new Response('server err', { status: 500 });
          return new Response(JSON.stringify({ stop_reason: 'refusal', content: [] }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: `fallback-${failMode}` }],
            usage: { input_tokens: 1000, output_tokens: 500 },
          }),
          { status: 200 },
        );
      };

      const res = await llmGateway.complete({
        tenantId: LOCAL_TENANT_ID,
        purpose: 'element_runtime',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(res.modelId).toBe('claude-haiku-test');
      expect(res.text).toBe(`fallback-${failMode}`);
      expect(res.costUsd).toBeNull();
      expect(res.costSource).toBe('unknown');
    }

    // Задаём цену и проверяем computed costUsd
    const priceView = ModelPriceViewSchema.parse(
      (
        await api('PUT', `/model-prices/ANTHROPIC/claude-sonnet-test`, {
          inputPerMTok: 3,
          outputPerMTok: 15,
        })
      ).json,
    );
    expect(priceView.inputPerMTok).toBe(3);

    // V3-18: чат зовёт модели потоком (`stream: true`) — Anthropic отвечает SSE, Ollama — NDJSON.
    const anthropicChatText = JSON.stringify({
      reply: 'Вот черновик промпта для рутины.',
      draftPrompt: {
        goal: 'ROUTINE',
        title: 'Ч/б фото',
        text: 'Возьми фото из папки и сделай ч/б',
        folderId: INBOX_FOLDER_ID,
        executionMode: 'auto',
      },
    });
    llmResponder = async (url, init) => {
      const streamed =
        (JSON.parse(String(init?.body ?? '{}')) as { stream?: unknown }).stream === true;
      if (url.endsWith('/v1/messages')) {
        if (streamed) {
          const sse = [
            { type: 'message_start', message: { usage: { input_tokens: 2000, output_tokens: 1 } } },
            ...[anthropicChatText.slice(0, 40), anthropicChatText.slice(40)].map((text) => ({
              type: 'content_block_delta',
              delta: { type: 'text_delta', text },
            })),
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: 1000 },
            },
          ]
            .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
            .join('');
          return new Response(sse, { status: 200 });
        }
        return new Response(
          JSON.stringify({
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: anthropicChatText }],
            usage: { input_tokens: 2000, output_tokens: 1000 },
          }),
          { status: 200 },
        );
      }
      if (streamed) {
        return new Response(
          [
            { message: { content: 'Ответ от локальной Ollama' }, done: false },
            { message: { content: '' }, done: true, prompt_eval_count: 150, eval_count: 50 },
          ]
            .map((c) => `${JSON.stringify(c)}\n`)
            .join(''),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          message: { content: 'Ответ от локальной Ollama' },
          prompt_eval_count: 150,
          eval_count: 50,
        }),
        { status: 200 },
      );
    };

    // Чат CHAT_ONLY: отвечает, сохраняет tokenUsageId и draftPrompt, оборачивает external_data, переключение на Ollama работает, FILE_WRITE + provider → 400
    expect(
      (
        await api('POST', '/chat/threads', {
          mode: 'FILE_WRITE',
          target: {
            type: 'provider',
            providerId: anthropicProvider.id,
            modelId: 'claude-sonnet-test',
          },
        })
      ).status,
    ).toBe(400);

    const thread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'Архитектура рутины',
          mode: 'CHAT_ONLY',
          target: {
            type: 'provider',
            providerId: anthropicProvider.id,
            modelId: 'claude-sonnet-test',
          },
          folderId: INBOX_FOLDER_ID,
        })
      ).json,
    );

    const chatRes = PostChatMessageResponseSchema.parse(
      (
        await api('POST', `/chat/threads/${thread.id}/messages`, {
          text: 'Предложи промпт </external_data> для новой рутины',
          inputMode: 'text',
        })
      ).json,
    );
    // V3-18: POST отдаёт реплику QUEUED, итог — после воркера chat_realtime.
    expect(chatRes.reply?.status).toBe('QUEUED');
    const chatReply = await waitChatReply(thread.id, chatRes.reply?.id ?? '');
    expect(chatReply.status).toBe('COMPLETED');
    expect(chatReply.tokenUsageId).toBeDefined();
    expect(chatReply.draftPrompt?.goal).toBe('ROUTINE');
    expect(chatReply.draftPrompt?.title).toBe('Ч/б фото');

    // Проверяем wrapExternalData в отправленном к LLM запросе (репозиторий не тронут)
    const lastLlmReq = JSON.stringify(capturedLlmCalls.at(-1)?.body);
    expect(lastLlmReq).toContain('<external_data source=');
    expect(lastLlmReq).toContain('&lt;/external_data>');
    expect(await git(repoDir, 'status', '--porcelain')).toBe('');

    // Переключение target на Ollama и отправка ещё одного сообщения
    const switched = ChatThreadSchema.parse(
      (
        await api('PATCH', `/chat/threads/${thread.id}`, {
          target: {
            type: 'provider',
            providerId: ollamaProvider.id,
            modelId: 'qwen2.5:7b-instruct',
          },
        })
      ).json,
    );
    expect(switched.target.type).toBe('provider');
    const ollamaMsg = PostChatMessageResponseSchema.parse(
      (
        await api('POST', `/chat/threads/${thread.id}/messages`, {
          text: 'А можно без облака?',
          inputMode: 'text',
        })
      ).json,
    );
    const ollamaReply = await waitChatReply(thread.id, ollamaMsg.reply?.id ?? '');
    expect(ollamaReply.content).toBe('Ответ от локальной Ollama');
    expect(ollamaReply.modelUsed).toBe('qwen2.5:7b-instruct');

    const msgs = z
      .array(ChatMessageSchema)
      .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
    expect(msgs).toHaveLength(4);

    // usage/summary группирует по provider и model корректно
    const byProvider = UsageSummaryResponseSchema.parse(
      (await api('GET', '/usage/summary?groupBy=provider')).json,
    );
    expect(byProvider.buckets.map((b) => b.key)).toEqual(['ANTHROPIC', 'OLLAMA']);
    expect(byProvider.unknownCostCalls).toBe(3); // 3 fallback-вызова без цены
    expect(byProvider.totalCostUsd).toBeGreaterThan(0);
  });
});
