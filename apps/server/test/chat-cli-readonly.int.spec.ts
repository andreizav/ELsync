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
  AiProviderSchema,
  ChatMessageSchema,
  ChatThreadSchema,
  ChatWorkStateSchema,
  CliAgentViewSchema,
  PostChatMessageResponseSchema,
  PublicationViewSchema,
  RevertPublicationResponseSchema,
  REALTIME_NAMESPACE,
  REALTIME_PATH,
  type ChatMessage,
} from '@elsync/shared';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AI_WORKER_FETCH } from '../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { Prisma } from '../src/generated/prisma/client.js';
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

describe('Чат проекта с CLI-целью: один Read-Only режим, plan-режим CLI (T08b, V3-11b)', () => {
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
    // Превью ветки /work здесь не собирается (нет pnpm-проекта во временном репозитории).
    vi.stubEnv('ELSYNC_PREVIEW_IN_TESTING', '0');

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

  it('V3-11b: у чата один режим — поле mode в создании и PATCH треда отклоняется (400)', async () => {
    const provider = AiProviderSchema.parse(
      (
        await api('POST', '/providers', {
          type: 'ANTHROPIC',
          name: 'Chat Provider Guard',
          apiKey: 'sk-ant-guard-key-1234567890',
        })
      ).json,
    );
    const target = { type: 'provider', providerId: provider.id, modelId: 'claude-sonnet-test' };

    expect((await api('POST', '/chat/threads', { mode: 'FILE_WRITE', target })).status).toBe(400);
    expect((await api('POST', '/chat/threads', { mode: 'CHAT_ONLY', target })).status).toBe(400);

    const thread = ChatThreadSchema.parse(
      (await api('POST', '/chat/threads', { title: 'Provider chat', target })).json,
    );
    expect(thread).not.toHaveProperty('mode');
    expect((await api('PATCH', `/chat/threads/${thread.id}`, { mode: 'FILE_WRITE' })).status).toBe(
      400,
    );
  });

  it('CLI-цель чата: --permission-mode plan, Read/Glob/Grep без Edit/Write/Bash, ничего не меняет кроме сообщений и token_usage', async () => {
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
  it('/work: смена режима без реплик; правки — в ветке-worktree треда, публикация вливает её в main и удаляет, откат безопасен', async () => {
    const socket = await connectSocket();
    const chatEvents: ChatMessage[] = [];
    try {
      const headBefore = await git(repoDir, 'rev-parse', 'HEAD');
      const thread = ChatThreadSchema.parse(
        (
          await api('POST', '/chat/threads', {
            title: 'Work mode',
            target: { type: 'cli', agent: 'claude_cli' },
          })
        ).json,
      );
      expect(thread.accessMode).toBe('read');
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
      const say = async (text: string): Promise<ChatMessage> => {
        const res = PostChatMessageResponseSchema.parse(
          (await api('POST', `/chat/threads/${thread.id}/messages`, { text, inputMode: 'text' }))
            .json,
        );
        return finalReply(res.reply?.id ?? '');
      };
      const workState = async () =>
        ChatWorkStateSchema.parse((await api('GET', `/chat/threads/${thread.id}/work`)).json);

      // Команда /work: в ленту ничего не пишется, режим виден по треду.
      const toWork = PostChatMessageResponseSchema.parse(
        (
          await api('POST', `/chat/threads/${thread.id}/messages`, {
            text: ' /WORK ',
            inputMode: 'text',
          })
        ).json,
      );
      expect(toWork.thread?.accessMode).toBe('work');
      expect(toWork.message).toBeUndefined();
      expect(toWork.reply).toBeUndefined();
      expect(await prisma.chatMessage.count({ where: { threadId: thread.id } })).toBe(0);
      expect((await workState()).session).toBeNull();

      // Первая правка открывает ветку feat/chat-* в worktree; main не меняется.
      const reply1 = await say('Сделай заметку [scenario:chat_file_write] [write:docs/work-a.md]');
      expect(reply1.status).toBe('COMPLETED');
      const card1 = reply1.cards?.find((c) => c.type === 'work_change');
      if (card1?.type !== 'work_change') throw new Error('нет карточки work_change');
      expect(card1.branch).toMatch(/^feat\/chat-/);
      expect(card1).toMatchObject({ filesChanged: 1 });

      const state1 = await workState();
      expect(state1.session).toMatchObject({
        jobId: card1.jobId,
        branch: card1.branch,
        status: 'READY_FOR_REVIEW',
        filesChanged: 1,
      });
      const wt1 = await prisma.worktree.findFirstOrThrow({ where: { branch: card1.branch } });
      expect(wt1.path.startsWith(worktreesDir)).toBe(true);
      expect(await git(wt1.path, 'show', '--name-only', '--format=', 'HEAD')).toContain(
        'docs/work-a.md',
      );
      expect(await git(repoDir, 'rev-parse', 'HEAD')).toBe(headBefore);
      expect(existsSync(path.join(repoDir, 'docs', 'work-a.md'))).toBe(false);

      const invocations = JSON.parse(
        await readFile(path.join(wt1.path, '.elsync', 'fake-claude-invocations.json'), 'utf8'),
      ) as FakeClaudeInvocation[];
      const inv = invocations.at(-1);
      if (!inv) throw new Error('missing work invocation');
      expect(inv.cwd).toBe(wt1.path);
      expect(inv.permissionMode).toBe('acceptEdits');
      for (const tool of ['Read', 'Edit', 'Write', 'Bash', 'Glob', 'Grep']) {
        expect(inv.allowedTools?.split(',')).toContain(tool);
      }
      const disallowed = inv.argv[inv.argv.indexOf('--disallowedTools') + 1] ?? '';
      expect(disallowed).toContain('Bash(git push*)');
      expect(disallowed).toContain('Bash(git merge*)');
      expect(disallowed).toContain('Read(./.env*)');
      expect(inv.envNames).not.toContain('ELSYNC_MASTER_KEY');
      expect(inv.envNames).not.toContain('DATABASE_URL');

      // Вторая правка — та же ветка, ещё один коммит хода.
      const reply2 = await say('Ещё заметка [scenario:chat_file_write]');
      const card2 = reply2.cards?.find((c) => c.type === 'work_change');
      expect(card2).toMatchObject({ jobId: card1.jobId, branch: card1.branch, filesChanged: 1 });
      expect(await git(wt1.path, 'rev-list', '--count', `${wt1.baseCommit}..HEAD`)).toBe('2');
      expect((await workState()).session?.filesChanged).toBe(1);

      // Публикация: ветка вливается в main и удаляется, сессия закрыта.
      const published = await api('POST', `/agent-jobs/${card1.jobId}/publish`, {});
      expect(published.status).toBe(200);
      expect(existsSync(path.join(repoDir, 'docs', 'work-a.md'))).toBe(true);
      expect(await git(repoDir, 'branch', '--list', card1.branch)).toBe('');
      expect(existsSync(wt1.path)).toBe(false);
      expect((await workState()).session).toBeNull();
      const threadAfter = ChatThreadSchema.parse(
        (await api('GET', `/chat/threads/${thread.id}`)).json,
      );
      expect(threadAfter.workJobId).toBeUndefined();
      expect(threadAfter.accessMode).toBe('work');

      // Следующая правка — новая ветка.
      const reply3 = await say('Новая задача [scenario:chat_file_write] [write:docs/work-c.md]');
      const card3 = reply3.cards?.find((c) => c.type === 'work_change');
      if (card3?.type !== 'work_change') throw new Error('нет карточки work_change');
      expect(card3.jobId).not.toBe(card1.jobId);
      expect(card3.branch).not.toBe(card1.branch);
      expect((await api('POST', `/agent-jobs/${card3.jobId}/discard`, {})).status).toBe(200);
      expect(await git(repoDir, 'branch', '--list', card3.branch)).toBe('');
      expect(existsSync(path.join(repoDir, 'docs', 'work-c.md'))).toBe(false);

      // Публикации: видна влитая ветка; откат — новым коммитом в main, повторный — 409.
      const publications = PublicationViewSchema.array().parse(
        (await api('GET', '/publications')).json,
      );
      const pub = publications.find((p) => p.branch === card1.branch);
      if (!pub) throw new Error('публикация не найдена');
      expect(pub).toMatchObject({ jobId: card1.jobId, jobKind: 'CHAT_WORK', revertCommit: null });
      expect(pub.title).toContain('Сделай заметку');
      const reverted = await api('POST', `/publications/${pub.id}/revert`, {});
      expect(reverted.status).toBe(200);
      const revertBody = RevertPublicationResponseSchema.parse(reverted.json);
      expect(revertBody.publication.revertedAt).not.toBeNull();
      expect(await git(repoDir, 'rev-parse', 'HEAD')).toBe(revertBody.revertCommit);
      expect(existsSync(path.join(repoDir, 'docs', 'work-a.md'))).toBe(false);
      expect(await git(repoDir, 'status', '--porcelain')).toBe('');
      expect(await git(repoDir, 'branch', '--list', 'revert/*')).toBe('');
      expect((await api('POST', `/publications/${pub.id}/revert`, {})).status).toBe(409);

      // /read — обратно в чтение, тоже без реплик.
      const toRead = PostChatMessageResponseSchema.parse(
        (await api('POST', `/chat/threads/${thread.id}/messages`, { text: '/read' })).json,
      );
      expect(toRead.thread?.accessMode).toBe('read');
      expect(toRead.message).toBeUndefined();
    } finally {
      socket.disconnect();
    }
  });

  it('права моделей: «только чтение» запрещает /work (403), провайдеру /work недоступен (409)', async () => {
    const agent = await prisma.cliAgent.findFirstOrThrow({
      where: { tenantId: LOCAL_TENANT_ID, type: 'CLAUDE_CLI' },
    });
    const patched = await api('PATCH', `/cli-agents/${agent.id}`, {
      chatAccess: { default: 'work', models: { 'claude-haiku-ro': 'read' } },
    });
    expect(patched.status).toBe(200);
    expect(CliAgentViewSchema.parse(patched.json).chatAccess).toEqual({
      default: 'work',
      models: { 'claude-haiku-ro': 'read' },
    });
    try {
      const thread = ChatThreadSchema.parse(
        (
          await api('POST', '/chat/threads', {
            title: 'RO model',
            target: { type: 'cli', agent: 'claude_cli', modelId: 'claude-haiku-ro' },
          })
        ).json,
      );
      const refused = await api('POST', `/chat/threads/${thread.id}/messages`, { text: '/work' });
      expect(refused.status).toBe(403);
      expect(refused.json).toMatchObject({ error: { code: 'CHAT_WORK_NOT_ALLOWED' } });
      expect(
        (await api('PATCH', `/chat/threads/${thread.id}`, { accessMode: 'work' })).status,
      ).toBe(403);

      // Модель с правом WORK — через PATCH; смена на модель «только чтение» возвращает read.
      const workThread = ChatThreadSchema.parse(
        (
          await api('PATCH', `/chat/threads/${thread.id}`, {
            target: { type: 'cli', agent: 'claude_cli', modelId: 'claude-opus-rw' },
            accessMode: 'work',
          })
        ).json,
      );
      expect(workThread.accessMode).toBe('work');
      const back = ChatThreadSchema.parse(
        (
          await api('PATCH', `/chat/threads/${thread.id}`, {
            target: { type: 'cli', agent: 'claude_cli', modelId: 'claude-haiku-ro' },
          })
        ).json,
      );
      expect(back.accessMode).toBe('read');
      expect(await prisma.chatMessage.count({ where: { threadId: thread.id } })).toBe(0);
    } finally {
      await prisma.cliAgent.update({
        where: { id: agent.id },
        data: { chatAccess: Prisma.DbNull },
      });
    }

    const provider = AiProviderSchema.parse(
      (
        await api('POST', '/providers', {
          type: 'ANTHROPIC',
          name: 'Work refuse provider',
          apiKey: 'sk-ant-work-key-1234567890',
        })
      ).json,
    );
    const providerThread = ChatThreadSchema.parse(
      (
        await api('POST', '/chat/threads', {
          title: 'Provider work',
          target: { type: 'provider', providerId: provider.id, modelId: 'claude-sonnet-test' },
        })
      ).json,
    );
    const refusedProvider = await api('POST', `/chat/threads/${providerThread.id}/messages`, {
      text: '/work',
    });
    expect(refusedProvider.status).toBe(409);
    expect(refusedProvider.json).toMatchObject({ error: { code: 'CHAT_WORK_TARGET_INVALID' } });
  });
});
