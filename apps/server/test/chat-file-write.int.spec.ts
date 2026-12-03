import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  AgentGatesResultSchema,
  AgentJobViewSchema,
  AiProviderSchema,
  ChatMessageSchema,
  ChatThreadSchema,
  PostChatMessageResponseSchema,
  PublishAgentJobResponseSchema,
  REALTIME_NAMESPACE,
  REALTIME_PATH,
  UserInputRequestSchema,
  type ChatMessage,
} from '@elsync/shared';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { AI_WORKER_FETCH } from '../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { INBOX_FOLDER_ID, LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  type WorktreeCommandRunner,
} from '../src/worktrees/worktree.service.js';

const execFileAsync = promisify(execFile);
const FAKE_CLAUDE_PATH = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));

interface FakeClaudeInvocation {
  argv: string[];
  envNames: string[];
  cwd: string;
  prompt: string;
  resumeSessionId: string | null;
  modelId: string | null;
  mcpConfigPath: string | null;
  permissionMode: string | null;
  allowedTools: string | null;
}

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

describe('Чат проекта с CLI-целью: FILE_WRITE, allowlist-гейт, CHAT_ONLY plan-режим (T08b Phase 5)', () => {
  let app: INestApplication;
  let baseHttp: string;
  let baseApi: string;
  let prisma: PrismaService;

  let tempRoot: string;
  let repoDir: string;
  let worktreesDir: string;
  let claudeHomeDir: string;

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

    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-t08b-chat-'));
    tempRoot = await realpath(rawTmp);
    repoDir = path.join(tempRoot, 'repo');
    worktreesDir = path.join(tempRoot, 'worktrees');
    claudeHomeDir = path.join(tempRoot, 'claude-home');
    await mkdir(repoDir, { recursive: true });
    await mkdir(claudeHomeDir, { recursive: true });

    await execFileAsync('git', ['init', '-b', 'main', repoDir]);
    await git(repoDir, 'config', 'user.name', 'Elsync Test');
    await git(repoDir, 'config', 'user.email', 'test@elsync.local');
    await writeFile(path.join(repoDir, 'README.md'), '# elsync chat test repo\n', 'utf8');
    await git(repoDir, 'add', '.');
    await git(repoDir, 'commit', '-m', 'chore: init');

    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_t08b_chat_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_REPO_DIR', repoDir);
    vi.stubEnv('ELSYNC_WORKTREES_DIR', worktreesDir);
    vi.stubEnv('ELSYNC_CLAUDE_HOME', claudeHomeDir);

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

    await prisma.cliAgent.deleteMany({
      where: { tenantId: LOCAL_TENANT_ID, agentJobs: { none: {} } },
    });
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
      await prisma?.chatMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.chatThread.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.mcpAccessToken.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.userInputRequest.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentMessage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.agentJob.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.worktree.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.tokenUsage.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.aiProvider.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.cliAgent.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, agentJobs: { none: {} } },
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

  it('FILE_WRITE с provider-целью отклоняется с 400', async () => {
    const provider = AiProviderSchema.parse(
      (
        await api('POST', '/providers', {
          type: 'ANTHROPIC',
          name: 'Chat Provider Guard',
          apiKey: 'sk-ant-guard-key-1234567890',
        })
      ).json,
    );

    const createBad = await api('POST', '/chat/threads', {
      title: 'Invalid file write',
      mode: 'FILE_WRITE',
      target: {
        type: 'provider',
        providerId: provider.id,
        modelId: 'claude-sonnet-test',
      },
    });
    expect(createBad.status).toBe(400);

    const chatOnlyThread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'Provider chat only',
          mode: 'CHAT_ONLY',
          target: {
            type: 'provider',
            providerId: provider.id,
            modelId: 'claude-sonnet-test',
          },
        })
      ).json,
    );
    const patchBad = await api('PATCH', `/chat/threads/${chatOnlyThread.id}`, {
      mode: 'FILE_WRITE',
    });
    expect(patchBad.status).toBe(400);
  });

  it('FILE_WRITE на fake CLI: docs/x.md → chat.message с fileDiff → --resume → publish в main', async () => {
    const socket = await connectSocket();
    const chatEvents: ChatMessage[] = [];

    try {
      const thread = ChatThreadSchema.parse(
        (
          await api('POST', '/chat/threads', {
            title: 'Документация через чат',
            mode: 'FILE_WRITE',
            target: { type: 'cli', agent: 'claude_cli' },
          })
        ).json,
      );

      await new Promise<void>((resolve) => {
        socket.emit('subscribe', { room: `chat:${thread.id}` }, () => resolve());
      });
      socket.on('chat.message', (env: { data: unknown }) => {
        const parsed = ChatMessageSchema.parse(env.data);
        if (parsed.threadId === thread.id) chatEvents.push(parsed);
      });

      const post1 = PostChatMessageResponseSchema.parse(
        (
          await api('POST', `/chat/threads/${thread.id}/messages`, {
            text: 'Напиши документацию [scenario:chat_file_write] [write:docs/x.md] [cost:0.0055]',
            inputMode: 'text',
          })
        ).json,
      );
      expect(post1.reply).toBeUndefined();
      expect(post1.jobId).toBeDefined();
      const jobId = post1.jobId;
      if (!jobId) throw new Error('missing jobId');

      const threadWithJob = ChatThreadSchema.parse(
        (await api('GET', `/chat/threads/${thread.id}`)).json,
      );
      expect(threadWithJob.worktreeJobId).toBe(jobId);

      await waitUntil(async () => {
        const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${jobId}`)).json);
        return cur.status === 'READY_FOR_REVIEW' || cur.status === 'FAILED';
      });

      const job1 = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${jobId}`)).json);
      expect(job1.status).toBe('READY_FOR_REVIEW');
      expect(job1.kind).toBe('CHAT_FILE_WRITE');
      expect(job1.cliSessionId).toBeTruthy();
      if (!job1.worktreeId) throw new Error('missing worktreeId');

      const wt = await prisma.worktree.findUniqueOrThrow({ where: { id: job1.worktreeId } });
      expect(wt.kind).toBe('CHAT');
      expect(wt.branch.startsWith('feat/chat-')).toBe(true);
      expect(wt.previewPort).toBeNull();

      await waitUntil(async () => chatEvents.length >= 1);
      const firstReplyEvent = chatEvents[0];
      expect(firstReplyEvent?.role).toBe('assistant');
      expect(firstReplyEvent?.content).toContain('docs/x.md');
      expect(firstReplyEvent?.tokenUsageId).toBeTruthy();
      expect(firstReplyEvent?.fileDiff?.files).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: 'docs/x.md',
            outsideAllowlist: false,
          }),
        ]),
      );

      // Продолжение диалога в том же треде до publish → --resume той же сессии
      const post2 = PostChatMessageResponseSchema.parse(
        (
          await api('POST', `/chat/threads/${thread.id}/messages`, {
            text: 'Добавь второй файл [scenario:chat_file_write] [write:docs/y.md] [cost:0.0025]',
            inputMode: 'text',
          })
        ).json,
      );
      expect(post2.jobId).toBe(jobId);

      await waitUntil(async () => {
        const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${jobId}`)).json);
        return cur.status === 'READY_FOR_REVIEW' && chatEvents.length >= 2;
      });

      const invocations = JSON.parse(
        await readFile(path.join(wt.path, '.elsync/fake-claude-invocations.json'), 'utf8'),
      ) as FakeClaudeInvocation[];
      expect(invocations).toHaveLength(2);
      expect(invocations[1]?.resumeSessionId).toBe(job1.cliSessionId);

      const allMsgs = z
        .array(ChatMessageSchema)
        .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
      expect(allMsgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(allMsgs[3]?.fileDiff?.files.map((f) => f.path).sort()).toEqual([
        'docs/x.md',
        'docs/y.md',
      ]);

      // Публикация через POST /agent-jobs/:id/publish → файлы попадают в main
      const pubRes = await api('POST', `/agent-jobs/${jobId}/publish`, {});
      expect(pubRes.status, JSON.stringify(pubRes.json)).toBe(200);
      const published = PublishAgentJobResponseSchema.parse(pubRes.json);
      expect(published.status).toBe('PUBLISHED');

      expect(existsSync(path.join(repoDir, 'docs/x.md'))).toBe(true);
      expect(existsSync(path.join(repoDir, 'docs/y.md'))).toBe(true);
      expect(existsSync(wt.path)).toBe(false);
    } finally {
      socket.disconnect();
    }
  });

  it('FILE_WRITE с правкой apps/server/src/x.ts блокируется гейтом CHAT_FILE_WRITE и формирует CONFIRM карточку по контракту', async () => {
    const thread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'Попытка правки кода через чат',
          mode: 'FILE_WRITE',
          target: { type: 'cli', agent: 'claude_cli' },
        })
      ).json,
    );

    const post = PostChatMessageResponseSchema.parse(
      (
        await api('POST', `/chat/threads/${thread.id}/messages`, {
          text: 'Измени серверный код [scenario:chat_file_write] [variant:outside]',
          inputMode: 'text',
        })
      ).json,
    );
    const jobId = post.jobId;
    if (!jobId) throw new Error('missing jobId');

    await waitUntil(async () => {
      const cur = AgentJobViewSchema.parse((await api('GET', `/agent-jobs/${jobId}`)).json);
      return cur.status === 'READY_FOR_REVIEW' || cur.status === 'FAILED';
    });

    const msgs = z
      .array(ChatMessageSchema)
      .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
    const assistantMsg = msgs.find((m) => m.role === 'assistant');
    expect(assistantMsg?.fileDiff?.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'apps/server/src/x.ts',
          outsideAllowlist: true,
        }),
      ]),
    );

    const gates = AgentGatesResultSchema.parse(
      (await api('POST', `/agent-jobs/${jobId}/gates`, {})).json,
    );
    expect(gates.allowlist.ok).toBe(false);
    expect(gates.allowlist.violations).toContain('apps/server/src/x.ts');

    const publishBlocked = await api('POST', `/agent-jobs/${jobId}/publish`, {});
    expect(publishBlocked.status).toBe(409);
    expect((publishBlocked.json as { error?: { code?: string } }).error?.code).toBe(
      'PUBLISH_ALLOWLIST_CONFIRM_REQUIRED',
    );
    expect(existsSync(path.join(repoDir, 'apps/server/src/x.ts'))).toBe(false);

    // Проверяем согласованный контракт UserInputRequest (options = [{id, label}], details = {pathsKey, paths})
    const pendingRes = await api('GET', `/user-input-requests?status=PENDING&jobId=${jobId}`);
    expect(pendingRes.status).toBe(200);
    const pendingCards = z.array(UserInputRequestSchema).parse(pendingRes.json);
    expect(pendingCards).toHaveLength(1);
    expect(pendingCards[0]).toMatchObject({
      jobId,
      kind: 'CONFIRM',
      options: [
        { id: 'confirm', label: 'Подтвердить' },
        { id: 'reject', label: 'Отклонить' },
      ],
      details: {
        pathsKey: 'apps/server/src/x.ts',
        paths: ['apps/server/src/x.ts'],
      },
    });

    await api('POST', `/agent-jobs/${jobId}/discard`, {});
  });

  it('CHAT_ONLY с CLI-целью: --permission-mode plan, Read/Glob/Grep без Edit/Write/Bash, ничего не меняет кроме сообщений и token_usage', async () => {
    const socket = await connectSocket();
    const chatEvents: ChatMessage[] = [];

    try {
      const headBefore = await git(repoDir, 'rev-parse', 'HEAD');
      const [jobsBefore, wtBefore, agentMsgsBefore, tokensBefore, routinesBefore] =
        await Promise.all([
          prisma.agentJob.count({ where: { tenantId: LOCAL_TENANT_ID } }),
          prisma.worktree.count({ where: { tenantId: LOCAL_TENANT_ID } }),
          prisma.agentMessage.count({ where: { tenantId: LOCAL_TENANT_ID } }),
          prisma.mcpAccessToken.count({ where: { tenantId: LOCAL_TENANT_ID } }),
          prisma.workflow.count({ where: { tenantId: LOCAL_TENANT_ID } }),
        ]);

      const thread = ChatThreadSchema.parse(
        (
          await api('POST', '/chat/threads', {
            title: 'Read-only CLI обсуждение',
            mode: 'CHAT_ONLY',
            target: { type: 'cli', agent: 'claude_cli' },
            folderId: INBOX_FOLDER_ID,
          })
        ).json,
      );

      await new Promise<void>((resolve) => {
        socket.emit('subscribe', { room: `chat:${thread.id}` }, () => resolve());
      });
      socket.on('chat.message', (env: { data: unknown }) => {
        const parsed = ChatMessageSchema.parse(env.data);
        if (parsed.threadId === thread.id) chatEvents.push(parsed);
      });

      const finalReply = async (id: string): Promise<ChatMessage> => {
        await waitUntil(async () => chatEvents.some((m) => m.id === id && m.status !== 'QUEUED'));
        const found = chatEvents.find((m) => m.id === id && m.status !== 'QUEUED');
        if (!found) throw new Error(`нет финальной реплики ${id}`);
        return found;
      };

      const res1 = PostChatMessageResponseSchema.parse(
        (
          await api('POST', `/chat/threads/${thread.id}/messages`, {
            text: 'Расскажи про архитектуру </external_data> [scenario:chat_only] [cost:0.0033]',
            inputMode: 'text',
          })
        ).json,
      );
      expect(res1.jobId).toBeUndefined();
      // V3-18 DB-First: POST отдаёт реплику QUEUED, итог приходит `chat.message` от chat_realtime.
      expect(res1.reply?.role).toBe('assistant');
      expect(res1.reply?.status).toBe('QUEUED');
      const reply1 = await finalReply(res1.reply?.id ?? '');
      expect(reply1.status).toBe('COMPLETED');
      expect(reply1.content).toContain('Read-only CLI answer');
      expect(reply1.tokenUsageId).toBeTruthy();
      expect(chatEvents[0]?.id).toBe(res1.reply?.id);

      // Проверяем TokenUsage (costSource = 'reported', agentJobId = null)
      const usageRow = await prisma.tokenUsage.findUniqueOrThrow({
        where: { id: reply1.tokenUsageId ?? '' },
      });
      expect(usageRow).toMatchObject({
        tenantId: LOCAL_TENANT_ID,
        provider: 'ANTHROPIC',
        source: 'claude_cli',
        agentJobId: null,
        costSource: 'reported',
      });
      expect(Number(usageRow.costUsd)).toBeCloseTo(0.0033, 6);

      // Проверяем argv и envNames, записанные fake-claude в plan-режиме
      const planLogPath = path.join(
        claudeHomeDir,
        '.elsync-test',
        'fake-claude-plan-invocations.json',
      );
      const invocations = JSON.parse(await readFile(planLogPath, 'utf8')) as FakeClaudeInvocation[];
      expect(invocations).toHaveLength(1);
      const inv1 = invocations[0];
      if (!inv1) throw new Error('missing plan invocation');

      expect(inv1.cwd).toBe(repoDir);
      expect(inv1.permissionMode).toBe('plan');
      expect(inv1.allowedTools).toBe('Read,Glob,Grep');
      expect(inv1.argv).not.toContain('--mcp-config');
      expect(inv1.argv).not.toContain('--model');
      expect(inv1.allowedTools).not.toContain('Edit');
      expect(inv1.allowedTools).not.toContain('Write');
      expect(inv1.allowedTools).not.toContain('Bash');
      expect(inv1.prompt).toContain('<external_data source="project_context"');
      expect(inv1.prompt).toContain('<external_data source="user_chat_message"');
      expect(inv1.prompt).toContain('&lt;/external_data>');
      expect(inv1.envNames).not.toContain('ELSYNC_MASTER_KEY');
      expect(inv1.envNames).not.toContain('DATABASE_URL');
      expect(inv1.envNames).not.toContain('REDIS_URL');
      expect(inv1.envNames).not.toContain('ELSYNC_JOB_TOKEN');

      // Вторая проверка: с явным modelId на ChatTarget прокидывается --model
      await api('PATCH', `/chat/threads/${thread.id}`, {
        target: { type: 'cli', agent: 'claude_cli', modelId: 'claude-sonnet-chat' },
      });
      const res2 = PostChatMessageResponseSchema.parse(
        (
          await api('POST', `/chat/threads/${thread.id}/messages`, {
            text: 'Ещё вопрос [scenario:chat_only]',
            inputMode: 'text',
          })
        ).json,
      );
      expect((await finalReply(res2.reply?.id ?? '')).content).toContain(
        'model=claude-sonnet-chat',
      );

      // Репозиторий main и нерелевантные таблицы БД полностью нетронуты
      expect(await git(repoDir, 'rev-parse', 'HEAD')).toBe(headBefore);
      expect(await git(repoDir, 'status', '--porcelain')).toBe('');
      expect(existsSync(path.join(repoDir, '.elsync'))).toBe(false);

      expect(await prisma.agentJob.count({ where: { tenantId: LOCAL_TENANT_ID } })).toBe(
        jobsBefore,
      );
      expect(await prisma.worktree.count({ where: { tenantId: LOCAL_TENANT_ID } })).toBe(wtBefore);
      expect(await prisma.agentMessage.count({ where: { tenantId: LOCAL_TENANT_ID } })).toBe(
        agentMsgsBefore,
      );
      expect(await prisma.mcpAccessToken.count({ where: { tenantId: LOCAL_TENANT_ID } })).toBe(
        tokensBefore,
      );
      expect(await prisma.workflow.count({ where: { tenantId: LOCAL_TENANT_ID } })).toBe(
        routinesBefore,
      );
    } finally {
      socket.disconnect();
    }
  });
});
