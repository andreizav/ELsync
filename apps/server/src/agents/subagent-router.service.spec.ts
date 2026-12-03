import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ElsyncError } from '../common/elsync-error.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { LlmCompleteRequest, LlmCompleteResult } from '../nodes/node-handler.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import type { LlmGatewayService } from '../usage/llm-gateway.service.js';
import { SubagentRouterService } from './subagent-router.service.js';

const JOB_ID = '01937a5e-0000-7000-8000-000000000011';
const INST_ID = '01937a5e-0000-7000-8000-000000000022';

function createMocks(completeImpl: (req: LlmCompleteRequest) => Promise<LlmCompleteResult>) {
  const published: Array<{ type: string; data: unknown }> = [];
  const prisma = {
    agentInstruction: {
      findFirst: vi.fn(async () => ({ id: INST_ID })),
    },
    agentJob: {
      findFirst: vi.fn(async () => null),
    },
  } as unknown as PrismaService;
  const llmGateway = {
    complete: vi.fn(completeImpl),
  } as unknown as LlmGatewayService;
  const realtime = {
    publish: vi.fn((_tenantId: string, type: string, data: unknown) => {
      published.push({ type, data });
    }),
  } as unknown as RealtimeService;

  return {
    router: new SubagentRouterService(prisma, llmGateway, realtime),
    llmGateway,
    published,
  };
}

describe('SubagentRouterService (V3-19: эскалация Tier 1 → Tier 2 → Tier 3)', () => {
  it('эскалирует Tier 1 (невалидная схема) → Tier 2 (ошибка 502) → Tier 3 (валидный ответ)', async () => {
    const calls: LlmCompleteRequest[] = [];
    const { router, published } = createMocks(async (req) => {
      calls.push(req);
      if (req.purpose === 'subagent_tier1') {
        return {
          provider: 'OLLAMA',
          modelId: 'qwen2.5:7b',
          text: '{"wrong":true}',
          data: { wrong: true },
          costUsd: 0,
          usage: { inputTokens: 80, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 },
        };
      }
      if (req.purpose === 'subagent_tier2') {
        throw new ElsyncError('PROVIDER_HTTP_ERROR', 'HTTP 502 Bad Gateway', undefined, {
          status: 502,
        });
      }
      return {
        provider: 'ANTHROPIC',
        modelId: 'claude-sonnet-5-5',
        text: '{"summary":"Готово"}',
        data: { summary: 'Готово' },
        costUsd: 0.0042,
        tokenUsageId: '01937a5e-0000-7000-8000-000000000099',
        usage: { inputTokens: 150, outputTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    });

    const res = await router.delegate({
      tenantId: 'owner',
      task: 'Сформируй JSON-резюме',
      tool: 'summarize',
      agentJobId: JOB_ID,
      outputSchema: {
        type: 'object',
        required: ['summary'],
        properties: { summary: { type: 'string', minLength: 1 } },
        additionalProperties: false,
      },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.tier).toBe(3);
    expect(res.data).toEqual({ summary: 'Готово' });
    expect(res.runs.map((r) => [r.tier, r.status])).toEqual([
      [1, 'escalated'],
      [2, 'escalated'],
      [3, 'ok'],
    ]);
    expect(calls.map((c) => c.attribution)).toEqual([
      { tier: 1, agentJobId: JOB_ID, agentInstructionId: INST_ID },
      { tier: 2, agentJobId: JOB_ID, agentInstructionId: INST_ID },
      { tier: 3, agentJobId: JOB_ID, agentInstructionId: INST_ID },
    ]);
    expect(published.filter((e) => e.type === 'subagent.run')).toHaveLength(3);
    expect(router.drainJobRuns(JOB_ID)).toHaveLength(3);
    expect(router.drainJobRuns(JOB_ID)).toEqual([]);
  });

  it('не эскалирует на облачные модели при TOKEN_BUDGET_EXCEEDED', async () => {
    const { router, llmGateway } = createMocks(async () => {
      throw new ElsyncError('TOKEN_BUDGET_EXCEEDED', 'Бюджет исчерпан', undefined, { status: 429 });
    });

    const res = await router.delegate({ tenantId: 'owner', task: 'Сводка' });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('TOKEN_BUDGET_EXCEEDED');
    expect(llmGateway.complete).toHaveBeenCalledTimes(1);
  });

  it('возвращает DELEGATE_NOT_CONFIGURED, если ни один профиль не настроен', async () => {
    const { router, published } = createMocks(async () => {
      throw new ElsyncError('MODEL_PROFILE_EMPTY', 'Не настроен', undefined, { status: 400 });
    });

    const res = await router.delegate({ tenantId: 'owner', task: 'Классифицируй' });
    expect(res).toEqual({
      ok: false,
      code: 'DELEGATE_NOT_CONFIGURED',
      message: expect.stringContaining('не настроены'),
      runs: [],
    });
    expect(published).toHaveLength(0);
  });

  it('оборачивает файлы worktree в <external_data> и блокирует .env и выход за пределы cwd', async () => {
    const wtDir = await mkdtemp(path.join(tmpdir(), 'elsync-delegate-wt-'));
    try {
      await writeFile(path.join(wtDir, 'notes.md'), 'hello world', 'utf8');
      await writeFile(path.join(wtDir, '.env'), 'SECRET=1', 'utf8');

      let seenPrompt = '';
      const { router } = createMocks(async (req) => {
        seenPrompt = req.messages.find((m) => m.role === 'user')?.content ?? '';
        return {
          provider: 'OLLAMA',
          modelId: 'qwen2.5:7b',
          text: 'ok',
          costUsd: 0,
          usage: { inputTokens: 20, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
        };
      });

      const okRes = await router.delegate({
        tenantId: 'owner',
        task: 'Прочитай заметки',
        cwd: wtDir,
        files: ['notes.md'],
      });
      expect(okRes.ok).toBe(true);
      expect(seenPrompt).toContain('<external_data source="worktree_file"');
      expect(seenPrompt).toContain('hello world');

      const envRes = await router.delegate({
        tenantId: 'owner',
        task: 'Прочитай .env',
        cwd: wtDir,
        files: ['.env'],
      });
      expect(envRes.ok).toBe(false);
      if (!envRes.ok) expect(envRes.code).toBe('DELEGATE_FILE_FORBIDDEN');

      const escapeRes = await router.delegate({
        tenantId: 'owner',
        task: 'Выйди наверх',
        cwd: wtDir,
        files: ['../outside.txt'],
      });
      expect(escapeRes.ok).toBe(false);
      if (!escapeRes.ok) expect(escapeRes.code).toBe('DELEGATE_FILE_OUTSIDE_WORKTREE');
    } finally {
      await rm(wtDir, { recursive: true, force: true });
    }
  });
});
