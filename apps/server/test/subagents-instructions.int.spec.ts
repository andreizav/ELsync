import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { QdrantClient } from '@qdrant/js-client-rest';
import {
  AgentGatesResultSchema,
  AgentInstructionLogResponseSchema,
  AgentInstructionViewSchema,
  ChatMessageSchema,
  ChatThreadSchema,
  PostChatMessageResponseSchema,
  PublishAgentJobResponseSchema,
  type AgentInstructionView,
  type SubagentRun,
} from '@elsync/shared';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AgentLogService } from '../src/agents/agent-log.service.js';
import { AI_WORKER_FETCH } from '../src/ai-worker/ai-worker.service.js';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { LOCAL_OWNER_USER_ID, LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { EMBEDDING_DIM, MEMORY_COLLECTION, MemoryService } from '../src/memory/memory.service.js';
import { RealtimeService } from '../src/realtime/realtime.service.js';
import { SecretsService } from '../src/secrets/secrets.service.js';
import { LLM_HTTP_FETCH } from '../src/usage/llm-gateway.service.js';
import {
  WORKTREE_COMMAND_RUNNER,
  type WorktreeCommandRunner,
} from '../src/worktrees/worktree.service.js';

const execFileAsync = promisify(execFile);
const FAKE_CLAUDE_PATH = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const MCP_BIN_PATH = fileURLToPath(new URL('../dist/mcp/stdio/main.js', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;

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

function deterministicVector(text: string): number[] {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const seed = Math.abs(hash) % 8;
  const raw = Array.from({ length: EMBEDDING_DIM }, (_v, i) => (i % 8 === seed ? 1 : 0.01));
  const norm = Math.hypot(...raw);
  return raw.map((x) => x / norm);
}

/**
 * V3-19: интеграционный тест контура `agent_instructions`, эскалации Tier 1 → Tier 2 → Tier 3,
 * дисковых логов с ротацией по TTL и выборочной индексации в Qdrant (сырые реплики чата не индексируются).
 */
describe('V3-19: agent_instructions, SubagentRouter (Tier 1→2→3), дисковые логи и Qdrant', () => {
  let app: INestApplication;
  let baseHttp: string;
  let baseApi: string;
  let prisma: PrismaService;
  let agentLogs: AgentLogService;
  let memory: MemoryService;

  let tempRoot: string;
  let repoDir: string;
  let worktreesDir: string;
  let logsDir: string;
  const createdProviderIds: string[] = [];
  const createdPriceIds: string[] = [];

  const qdrantCollection = `elsync_experience_v1_it_${Date.now()}_${randomBytes(3).toString('hex')}`;
  const qdrantClient = new QdrantClient({
    url: inject('qdrantUrl'),
    apiKey: inject('qdrantApiKey') || undefined,
    checkCompatibility: false,
  });

  const subagentEvents: SubagentRun[] = [];
  const instructionEvents: AgentInstructionView[] = [];

  const mockCommandRunner: WorktreeCommandRunner = {
    async runGateStep() {
      return { ok: true, durationMs: 5 };
    },
  };

  const llmFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

    // Tier 1 (Ollama, $0): намеренно возвращает JSON, нарушающий outputSchema → эскалация на Tier 2.
    if (url.startsWith('http://tier1-ollama.test')) {
      return Response.json({
        message: { role: 'assistant', content: '{"wrongField":"not-valid"}' },
        done: true,
        prompt_eval_count: 90,
        eval_count: 10,
      });
    }

    // Tier 2 (OpenAI-compat Flash): сбой провайдера HTTP 503 → эскалация на Tier 3, либо поток чата.
    if (url.startsWith('http://tier2-flash.test')) {
      if (body['stream'] === true) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"content":"{\\"reply\\":\\"Бытовая реплика чата\\"}"}}]}\n\n' +
                  'data: {"choices":[],"usage":{"prompt_tokens":40,"completion_tokens":8}}\n\ndata: [DONE]\n\n',
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }
      return new Response('upstream overloaded', { status: 503 });
    }

    // Tier 3 (Anthropic Sonnet): возвращает валидный JSON по outputSchema.
    if (url.startsWith('http://tier3-anthropic.test')) {
      if (url.endsWith('/v1/messages/count_tokens')) {
        return Response.json({ input_tokens: 120 });
      }
      return Response.json({
        id: 'msg_tier3',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: '{"summary":"README elsync успешно суммаризирован"}' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 140, output_tokens: 22 },
      });
    }

    throw new Error(`Неожиданный LLM URL: ${url}`);
  };

  const mockAiWorkerFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/embed')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { texts?: string[] };
      const texts = body.texts ?? [];
      return Response.json({
        vectors: texts.map((t) => deterministicVector(t)),
        model: 'multilingual-e5-base',
        dim: EMBEDDING_DIM,
      });
    }
    return Response.json({ status: 'ok' });
  };

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) throw new Error('Требуется Redis из elsync-dev');

    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-v3-19-it-'));
    tempRoot = await realpath(rawTmp);
    repoDir = path.join(tempRoot, 'repo');
    worktreesDir = path.join(tempRoot, 'worktrees');
    logsDir = path.join(tempRoot, 'logs');
    await mkdir(repoDir, { recursive: true });
    await execFileAsync('git', ['init', '-b', 'main', repoDir]);
    await git(repoDir, 'config', 'user.name', 'Elsync Test');
    await git(repoDir, 'config', 'user.email', 'test@elsync.local');
    await writeFile(path.join(repoDir, 'README.md'), '# elsync V3 test repo\n', 'utf8');
    await git(repoDir, 'add', '.');
    await git(repoDir, 'commit', '-m', 'chore: init');

    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('QDRANT_URL', inject('qdrantUrl'));
    vi.stubEnv('QDRANT_API_KEY', inject('qdrantApiKey'));
    vi.stubEnv('AI_WORKER_URL', 'http://ai-worker.test');
    vi.stubEnv('BULLMQ_PREFIX', `elsync_v3_19_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_REPO_DIR', repoDir);
    vi.stubEnv('ELSYNC_WORKTREES_DIR', worktreesDir);
    vi.stubEnv('ELSYNC_LOGS_DIR', logsDir);
    vi.stubEnv('ELSYNC_LOG_TTL_DAYS', '7');
    vi.stubEnv('ELSYNC_MCP_BIN', MCP_BIN_PATH);
    vi.stubEnv('ELSYNC_CLAUDE_HOME', path.join(tempRoot, 'claude-home'));
    vi.stubEnv('ELSYNC_PREVIEW_IN_TESTING', '0');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LLM_HTTP_FETCH)
      .useValue(llmFetch)
      .overrideProvider(AI_WORKER_FETCH)
      .useValue(mockAiWorkerFetch)
      .overrideProvider(MEMORY_COLLECTION)
      .useValue(qdrantCollection)
      .overrideProvider(WORKTREE_COMMAND_RUNNER)
      .useValue(mockCommandRunner)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseHttp = await app.getUrl();
    baseApi = `${baseHttp}/api/v1`;
    vi.stubEnv('ELSYNC_API_URL', baseHttp);

    prisma = app.get(PrismaService);
    agentLogs = app.get(AgentLogService);
    memory = app.get(MemoryService);
    await waitUntil(async () => (await memory.health(2_000)).status === 'ok');

    const secrets = app.get(SecretsService);
    const realtime = app.get(RealtimeService);
    vi.spyOn(realtime, 'publish').mockImplementation(((
      tenantId: string,
      type: Parameters<RealtimeService['publish']>[1],
      data: unknown,
      rooms?: Parameters<RealtimeService['publish']>[3],
    ) => {
      if (type === 'subagent.run') subagentEvents.push(data as SubagentRun);
      if (type === 'agent.instruction.updated') {
        instructionEvents.push(data as AgentInstructionView);
      }
      return RealtimeService.prototype.publish.call(realtime, tenantId, type, data as never, rooms);
    }) as RealtimeService['publish']);

    // Строковый триггер PostgreSQL на `agent_instructions`: считает КАЖДЫЙ INSERT/UPDATE/DELETE.
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS _v3_19_instruction_writes (
        seq SERIAL PRIMARY KEY,
        instruction_id TEXT NOT NULL,
        op TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE OR REPLACE FUNCTION _v3_19_record_instruction_write() RETURNS TRIGGER AS $$
      BEGIN
        IF (TG_OP = 'DELETE') THEN
          INSERT INTO _v3_19_instruction_writes (instruction_id, op, status) VALUES (OLD.id, TG_OP, OLD.status::text);
          RETURN OLD;
        ELSE
          INSERT INTO _v3_19_instruction_writes (instruction_id, op, status) VALUES (NEW.id, TG_OP, NEW.status::text);
          RETURN NEW;
        END IF;
      END;
      $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS trg_v3_19_instruction_writes ON agent_instructions;
      CREATE TRIGGER trg_v3_19_instruction_writes
        AFTER INSERT OR UPDATE OR DELETE ON agent_instructions
        FOR EACH ROW EXECUTE FUNCTION _v3_19_record_instruction_write();
    `);

    // Регистрируем фейковый Claude CLI.
    await prisma.cliAgent.deleteMany({
      where: { tenantId: LOCAL_TENANT_ID, type: 'CLAUDE_CLI', agentJobs: { none: {} } },
    });
    await prisma.cliAgent.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        type: 'CLAUDE_CLI',
        binPath: FAKE_CLAUDE_PATH,
        isDefault: true,
        authMode: 'subscription_login',
        lastCheckOk: true,
        lastCheckAt: new Date(),
      },
    });

    // 3 провайдера и 3 профиля уровней делегирования: Tier 1 (Ollama) → Tier 2 (Flash) → Tier 3 (Sonnet).
    const secFlash = await secrets.put(LOCAL_TENANT_ID, 'v3-19:flash', 'sk-flash-1234', {
      userId: LOCAL_OWNER_USER_ID,
    });
    const secAnthropic = await secrets.put(LOCAL_TENANT_ID, 'v3-19:anthropic', 'sk-ant-1234', {
      userId: LOCAL_OWNER_USER_ID,
    });

    const pTier1 = await prisma.aiProvider.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        type: 'OLLAMA',
        name: 'Tier 1 Ollama',
        baseUrl: 'http://tier1-ollama.test',
        enabled: true,
      },
    });
    const pTier2 = await prisma.aiProvider.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        type: 'OPENAI_COMPAT',
        name: 'Tier 2 Flash',
        baseUrl: 'http://tier2-flash.test/v1',
        secretId: secFlash.secretId,
        enabled: true,
      },
    });
    const pTier3 = await prisma.aiProvider.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        type: 'ANTHROPIC',
        name: 'Tier 3 Sonnet',
        baseUrl: 'http://tier3-anthropic.test',
        secretId: secAnthropic.secretId,
        enabled: true,
      },
    });
    createdProviderIds.push(pTier1.id, pTier2.id, pTier3.id);

    const priceRow = await prisma.modelPrice.create({
      data: {
        provider: 'ANTHROPIC',
        modelId: 'claude-sonnet-5-5',
        inputPerMTok: 3,
        outputPerMTok: 15,
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    createdPriceIds.push(priceRow.id);

    for (const [purpose, providerId, modelId] of [
      ['subagent_tier1', pTier1.id, 'qwen2.5:7b'],
      ['subagent_tier2', pTier2.id, 'gemini-flash-compat'],
      ['routine_build', pTier3.id, 'claude-sonnet-5-5'],
    ] as const) {
      await prisma.modelProfile.upsert({
        where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose } },
        create: {
          tenantId: LOCAL_TENANT_ID,
          purpose,
          primary: { providerId, modelId },
          fallbacks: [],
        },
        update: {
          primary: { providerId, modelId },
          fallbacks: [],
        },
      });
    }
  });

  afterAll(async () => {
    try {
      await prisma?.$executeRawUnsafe(`
        DROP TRIGGER IF EXISTS trg_v3_19_instruction_writes ON agent_instructions;
        DROP FUNCTION IF EXISTS _v3_19_record_instruction_write();
        DROP TABLE IF EXISTS _v3_19_instruction_writes;
      `);
      await prisma?.modelProfile.updateMany({
        where: {
          tenantId: LOCAL_TENANT_ID,
          purpose: { in: ['subagent_tier1', 'subagent_tier2', 'routine_build'] },
        },
        data: { primary: Prisma.JsonNull, fallbacks: [] },
      });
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
      if (createdPriceIds.length > 0) {
        await prisma?.modelPrice.deleteMany({ where: { id: { in: createdPriceIds } } });
      }
      if (createdProviderIds.length > 0) {
        await prisma?.aiProvider.deleteMany({ where: { id: { in: createdProviderIds } } });
      }
      await prisma?.secret.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, name: { startsWith: 'v3-19:' } },
      });
      await qdrantClient.deleteCollection(qdrantCollection).catch(() => {});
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

  it('полный цикл: чат не пишется в Qdrant; инструкция делает ровно 2 записи в БД, эскалирует Tier 1→2→3, пишет и ротирует лог по TTL, индексирует итог при publish', async () => {
    // 1) Отправляем бытовую реплику в чат и убеждаемся, что сырые реплики НЕ попадают в Qdrant.
    const tier2Provider = await prisma.aiProvider.findFirstOrThrow({
      where: { tenantId: LOCAL_TENANT_ID, name: 'Tier 2 Flash' },
    });
    const threadRes = await api('POST', '/chat/threads', {
      title: 'V3-19 чат',
      target: { type: 'provider', providerId: tier2Provider.id, modelId: 'gemini-flash-compat' },
    });
    expect(threadRes.status).toBe(201);
    const thread = ChatThreadSchema.parse(threadRes.json);

    const chatPost = await api('POST', `/chat/threads/${thread.id}/messages`, {
      text: 'Привет! Что умеет песочница?',
    });
    expect(chatPost.status).toBe(200);
    const posted = PostChatMessageResponseSchema.parse(chatPost.json);

    await waitUntil(async () => {
      const msgs = z
        .array(ChatMessageSchema)
        .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
      return msgs.some((m) => m.id === posted.reply?.id && m.status === 'COMPLETED');
    });

    const scrollBefore = await qdrantClient.scroll(qdrantCollection, { limit: 20 });
    expect(scrollBefore.points).toHaveLength(0);

    // 2) «Отдать CLI-оркестратору»: POST /agent-instructions → карточка agent_instruction в ленте,
    // fake-claude вызывает MCP `delegate` (Tier 1 невалидный JSON → Tier 2 503 → Tier 3 ok) и пишет docs/v3-19-summary.md.
    const createInstRes = await api('POST', '/agent-instructions', {
      scopeType: 'PROJECT',
      chatSessionId: thread.id,
      sourceMessageId: posted.reply?.id,
      promptText:
        '[scenario:delegate_doc] [write:docs/v3-19-summary.md] Собери сводку README через субагента',
      targetOrchestrator: 'claude_cli',
    });
    expect(createInstRes.status).toBe(201);
    const createdInst = AgentInstructionViewSchema.parse(createInstRes.json);
    expect(createdInst.status).toBe('QUEUED');
    expect(createdInst.logFileUri?.startsWith('file://')).toBe(true);

    // В ленте чата появилась карточка `agent_instruction` (без старого `fileDiff`).
    const chatMessages = z
      .array(ChatMessageSchema)
      .parse((await api('GET', `/chat/threads/${thread.id}/messages`)).json);
    expect(
      chatMessages.some((m) =>
        (m.cards ?? []).some(
          (c) => c.type === 'agent_instruction' && c.instructionId === createdInst.id,
        ),
      ),
    ).toBe(true);

    // Дожидаемся завершения задачи в worktree (`DEMO_READY`).
    await waitUntil(async () => {
      const cur = AgentInstructionViewSchema.parse(
        (await api('GET', `/agent-instructions/${createdInst.id}`)).json,
      );
      return cur.status === 'DEMO_READY' || cur.status === 'FAILED';
    });

    const demoInst = AgentInstructionViewSchema.parse(
      (await api('GET', `/agent-instructions/${createdInst.id}`)).json,
    );
    expect(demoInst.status).toBe('DEMO_READY');
    expect(demoInst.jobStatus).toBe('READY_FOR_REVIEW');

    // 3) Проверяем эскалацию Tier 1 → Tier 2 → Tier 3 в `subagentRuns` и в `token_usage`.
    expect(demoInst.subagentRuns.map((r) => [r.tool, r.tier, r.status])).toEqual([
      ['summarize', 1, 'escalated'],
      ['summarize', 2, 'escalated'],
      ['summarize', 3, 'ok'],
    ]);
    expect(demoInst.subagentRuns[0]?.costUsd).toBe(0);
    expect(demoInst.subagentRuns[2]?.costUsd).toBeGreaterThan(0);
    expect(subagentEvents.filter((e) => e.agentInstructionId === createdInst.id)).toHaveLength(3);

    const usageRows = await prisma.tokenUsage.findMany({
      where: { tenantId: LOCAL_TENANT_ID, agentInstructionId: createdInst.id },
      orderBy: { at: 'asc' },
    });
    // Tier 1 (Ollama, $0) + Tier 3 субагент (Anthropic) + Tier 3 сам CLI-оркестратор.
    expect(usageRows.map((u) => u.tier)).toEqual([1, 3, 3]);
    expect(Number(usageRows[0]?.costUsd)).toBe(0);

    // 4) Проверяем дисковый лог (`GET /agent-instructions/:id/log`) до ротации.
    const logRes = await api('GET', `/agent-instructions/${createdInst.id}/log`);
    expect(logRes.status).toBe(200);
    const logBefore = AgentInstructionLogResponseSchema.parse(logRes.json);
    expect(logBefore.available).toBe(true);
    expect(logBefore.text).toContain('docs/v3-19-summary.md (tier=3)');
    expect(logBefore.text).not.toContain('sk-ant-1234');

    // 5) Гейты + публикация в `main`: статус становится `PUBLISHED`, файл влит в `main`,
    // итог инструкции проиндексирован в Qdrant `elsync_experience_v1`.
    const jobId = demoInst.agentJobId;
    if (!jobId) throw new Error('Ожидался agentJobId');

    const gatesRes = await api('POST', `/agent-jobs/${jobId}/gates`, {});
    expect(gatesRes.status).toBe(200);
    const gates = AgentGatesResultSchema.parse(gatesRes.json);
    expect(gates.allowlist.ok).toBe(true);

    const publishRes = await api('POST', `/agent-jobs/${jobId}/publish`, {});
    expect(publishRes.status).toBe(200);
    const published = PublishAgentJobResponseSchema.parse(publishRes.json);
    expect(published.status).toBe('PUBLISHED');

    const mergedDoc = await readFile(path.join(repoDir, 'docs', 'v3-19-summary.md'), 'utf8');
    expect(mergedDoc).toContain('README elsync успешно суммаризирован');

    const finalInst = AgentInstructionViewSchema.parse(
      (await api('GET', `/agent-instructions/${createdInst.id}`)).json,
    );
    expect(finalInst.status).toBe('PUBLISHED');
    expect(instructionEvents.some((e) => e.id === createdInst.id && e.status === 'PUBLISHED')).toBe(
      true,
    );

    // СТРОГИЙ ИНВАРИАНТ DB-First: в `agent_instructions` ровно 2 записи за весь жизненный цикл!
    const writes = await prisma.$queryRawUnsafe<Array<{ op: string; status: string }>>(
      `SELECT op, status FROM _v3_19_instruction_writes WHERE instruction_id = $1 ORDER BY seq ASC`,
      createdInst.id,
    );
    expect(writes).toEqual([
      { op: 'INSERT', status: 'QUEUED' },
      { op: 'UPDATE', status: 'DEMO_READY' },
    ]);

    // В Qdrant проиндексирован ТОЛЬКО итог `agent_instruction` (`kind = instruction_result`), без сырых реплик чата.
    const scrollAfter = await qdrantClient.scroll(qdrantCollection, {
      limit: 20,
      with_payload: true,
    });
    expect(scrollAfter.points).toHaveLength(1);
    expect(scrollAfter.points[0]?.payload).toMatchObject({
      tenant_id: LOCAL_TENANT_ID,
      kind: 'instruction_result',
      ref: { instructionId: createdInst.id },
      success: true,
    });

    // 6) Ротация логов по TTL (`ELSYNC_LOG_TTL_DAYS = 7`): состариваем файл на 9 дней → удаляется.
    const logPath = path.join(agentLogs.logsDir, `${jobId}.log`);
    const nineDaysAgo = new Date(Date.now() - 9 * DAY_MS);
    await utimes(logPath, nineDaysAgo, nineDaysAgo);

    const removed = await agentLogs.rotate(Date.now());
    expect(removed).toBe(1);

    const logAfter = AgentInstructionLogResponseSchema.parse(
      (await api('GET', `/agent-instructions/${createdInst.id}/log`)).json,
    );
    expect(logAfter.available).toBe(false);
    expect(logAfter.text).toBe('');
  });
});
