import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import type { CliAgent } from '../generated/prisma/client.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import { SecretValue } from '../secrets/secret-value.js';
import type { SecretsService } from '../secrets/secrets.service.js';
import type { UsageService } from '../usage/usage.service.js';
import {
  CliAgentRunner,
  buildCliChildEnv,
  parseAgyStreamJsonLine,
  parseCliStreamLine,
  parseGeminiStreamJsonLine,
  withGeminiAuthHint,
  type CliSpawnFn,
} from './cli-agent-runner.service.js';

const JOB_ID = '01937a5e-0001-7000-8000-0000000000a1';

const geminiAgent: CliAgent = {
  id: 'agent-gemini',
  tenantId: 'owner',
  type: 'GEMINI_CLI',
  binPath: '/usr/local/bin/gemini',
  version: '0.70.0',
  isDefault: false,
  authMode: 'subscription_login',
  secretId: null,
  localProviderId: null,
  localModelId: null,
  lastCheckAt: null,
  lastCheckOk: null,
  lastCheckOutput: null,
  chatAccess: null,
};

const claudeAgent: CliAgent = {
  ...geminiAgent,
  id: 'agent-claude',
  type: 'CLAUDE_CLI',
  binPath: '/usr/local/bin/claude',
  isDefault: true,
};

function makeMocks() {
  const messages: Array<Record<string, unknown>> = [];
  const jobUpdates: Array<Record<string, unknown>> = [];
  const prisma = {
    agentJob: {
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        jobUpdates.push(data);
        return data;
      }),
    },
    agentMessage: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `01937a5e-0001-7000-8000-00000000010${messages.length}`,
          createdAt: new Date('2026-12-03T10:00:00.000Z'),
          ...data,
        };
        messages.push(row);
        return row;
      }),
    },
    aiProvider: {
      findFirst: vi.fn(async () => ({
        type: 'LM_STUDIO',
        baseUrl: 'http://127.0.0.1:1234/v1',
        enabled: true,
        secretId: null,
      })),
    },
  } as unknown as PrismaService;
  const secrets = {
    reveal: vi.fn(async () => new SecretValue('gemini-api-key-value')),
  } as unknown as SecretsService;
  const usage = {
    recordReportedUsage: vi.fn(async () => ({ id: 'usage-gemini' })),
  } as unknown as UsageService;
  const realtime = { publish: vi.fn() } as unknown as RealtimeService;
  return { prisma, secrets, usage, realtime, messages, jobUpdates };
}

function spawnEmitting(
  lines: readonly string[],
  capture: { args?: readonly string[]; env?: NodeJS.ProcessEnv } = {},
): CliSpawnFn {
  return (_cmd, args, options) => {
    capture.args = args;
    capture.env = options.env;
    const ee = new EventEmitter() as ChildProcess;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    ee.stdout = stdout;
    ee.stderr = stderr;
    ee.kill = vi.fn(() => true);
    queueMicrotask(() => {
      for (const line of lines) stdout.write(`${line}\n`);
      stdout.end();
      stderr.end();
      ee.emit('close', 0, null);
    });
    return ee;
  };
}

const GEMINI_STREAM = [
  JSON.stringify({ type: 'init', timestamp: 't', session_id: 'g-sess-1', model: 'gemini-2.5-pro' }),
  JSON.stringify({ type: 'message', role: 'user', content: 'Сделай узел' }),
  JSON.stringify({ type: 'message', role: 'assistant', content: 'Читаю ', delta: true }),
  JSON.stringify({ type: 'message', role: 'assistant', content: 'файлы.', delta: true }),
  JSON.stringify({
    type: 'tool_use',
    tool_name: 'read_file',
    tool_id: 'call-1',
    parameters: { file_path: 'README.md' },
  }),
  JSON.stringify({ type: 'tool_result', tool_id: 'call-1', status: 'success' }),
  JSON.stringify({ type: 'message', role: 'assistant', content: 'Готово: узел ', delta: true }),
  JSON.stringify({ type: 'message', role: 'assistant', content: 'создан.', delta: true }),
  JSON.stringify({
    type: 'result',
    status: 'success',
    stats: {
      total_tokens: 1500,
      input_tokens: 1200,
      output_tokens: 300,
      cached: 400,
      duration_ms: 900,
      tool_calls: 1,
      models: { 'gemini-2.5-pro': { input_tokens: 1200 } },
    },
  }),
];

describe('parseGeminiStreamJsonLine (V3-11c)', () => {
  it('разбирает init, дельты ассистента, tool_use и result со статистикой', () => {
    expect(parseGeminiStreamJsonLine(GEMINI_STREAM[0] ?? '')).toEqual({
      kind: 'init',
      sessionId: 'g-sess-1',
      model: 'gemini-2.5-pro',
    });
    // Реплика пользователя (эхо промпта) не считается ответом.
    expect(parseGeminiStreamJsonLine(GEMINI_STREAM[1] ?? '')).toEqual({ kind: 'ignore' });
    expect(parseGeminiStreamJsonLine(GEMINI_STREAM[2] ?? '')).toEqual({
      kind: 'assistant_delta',
      text: 'Читаю ',
    });
    expect(parseGeminiStreamJsonLine(GEMINI_STREAM[4] ?? '')).toEqual({
      kind: 'assistant',
      sessionId: null,
      blocks: [
        { type: 'tool_use', id: 'call-1', name: 'read_file', input: { file_path: 'README.md' } },
      ],
    });
    expect(parseGeminiStreamJsonLine(GEMINI_STREAM[5] ?? '')).toEqual({
      kind: 'unknown',
      eventType: 'tool_result',
    });
    expect(parseGeminiStreamJsonLine(GEMINI_STREAM[8] ?? '')).toEqual({
      kind: 'result',
      sessionId: null,
      isError: false,
      resultText: null,
      modelId: 'gemini-2.5-pro',
      totalCostUsd: null,
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 400,
      cacheWriteTokens: 0,
    });
  });

  it('result со status=error несёт текст ошибки; мусор не роняет разбор', () => {
    const parsed = parseGeminiStreamJsonLine(
      JSON.stringify({
        type: 'result',
        status: 'error',
        error: { type: 'FatalAuthenticationError', message: 'Не выполнен вход в Google' },
        stats: { input_tokens: 0, output_tokens: 0 },
      }),
    );
    expect(parsed).toMatchObject({
      kind: 'result',
      isError: true,
      resultText: 'Не выполнен вход в Google',
    });
    expect(parseGeminiStreamJsonLine('Loaded cached credentials.')).toEqual({
      kind: 'invalid_json',
      raw: 'Loaded cached credentials.',
    });
    expect(parseGeminiStreamJsonLine('  ')).toEqual({ kind: 'ignore' });
  });

  it('parseCliStreamLine выбирает диалект по типу агента', () => {
    const geminiInit = GEMINI_STREAM[0] ?? '';
    expect(parseCliStreamLine('GEMINI_CLI', geminiInit)).toMatchObject({ kind: 'init' });
    // Для Claude это неизвестное событие (у Claude init — `system/subtype=init`).
    expect(parseCliStreamLine('CLAUDE_CLI', geminiInit)).toEqual({
      kind: 'unknown',
      eventType: 'init',
    });
  });

  it('разбирает поток Antigravity CLI (agy): init, step_update (agent_response + tool) и result', () => {
    const agyInit = JSON.stringify({
      event: 'init',
      conversation_id: 'conv-agy-1',
      init: { cwd: '/tmp/wt', model: 'gemini-4-carbon-medium', permission_mode: 'request-review' },
    });
    const agyDelta = JSON.stringify({
      event: 'step_update',
      step_update: {
        conversation_id: 'conv-agy-1',
        step_index: 1,
        state: 'ACTIVE',
        step_type: 'agent_response',
        text_delta: 'Привет ',
      },
    });
    const agyToolActive = JSON.stringify({
      event: 'step_update',
      step_update: {
        conversation_id: 'conv-agy-1',
        step_index: 2,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'view_file',
      },
    });
    const agyToolDone = JSON.stringify({
      event: 'step_update',
      step_update: {
        conversation_id: 'conv-agy-1',
        step_index: 2,
        state: 'DONE',
        step_type: 'tool',
        tool_name: 'view_file',
        tool_info: { name: 'view_file', parameters: { Path: 'README.md' }, output: 'ok' },
      },
    });
    const agyResult = JSON.stringify({
      event: 'result',
      result: {
        conversation_id: 'conv-agy-1',
        status: 'SUCCESS',
        response: 'Привет мир\n',
        usage: {
          input_tokens: 16200,
          output_tokens: 45,
          thinking_tokens: 20,
          cache_read_tokens: 8100,
          total_tokens: 16245,
        },
      },
    });

    expect(parseAgyStreamJsonLine(agyInit)).toEqual({
      kind: 'init',
      sessionId: 'conv-agy-1',
      model: 'gemini-4-carbon-medium',
    });
    expect(parseCliStreamLine('GEMINI_CLI', agyDelta)).toEqual({
      kind: 'assistant_delta',
      text: 'Привет ',
    });
    // ACTIVE у tool пропускается, чтобы не дублировать сообщение при приходе DONE.
    expect(parseCliStreamLine('GEMINI_CLI', agyToolActive)).toEqual({ kind: 'ignore' });
    expect(parseCliStreamLine('GEMINI_CLI', agyToolDone)).toEqual({
      kind: 'assistant',
      sessionId: 'conv-agy-1',
      blocks: [
        {
          type: 'tool_use',
          id: 'step-2',
          name: 'view_file',
          input: { Path: 'README.md' },
        },
      ],
    });
    expect(parseCliStreamLine('GEMINI_CLI', agyResult)).toEqual({
      kind: 'result',
      sessionId: 'conv-agy-1',
      isError: false,
      resultText: 'Привет мир',
      modelId: null,
      totalCostUsd: null,
      inputTokens: 16200,
      outputTokens: 45,
      cacheReadTokens: 8100,
      cacheWriteTokens: 0,
    });
  });
});

describe('buildCliChildEnv — Gemini CLI', () => {
  it('ключ Gemini уходит только в GEMINI_API_KEY, мастер-ключ и DATABASE_URL — никогда', () => {
    vi.stubEnv('ELSYNC_MASTER_KEY', 'master');
    vi.stubEnv('DATABASE_URL', 'postgresql://x');
    vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'my-gcp-project');
    try {
      const env = buildCliChildEnv({ geminiApiKey: 'AIza-test' });
      expect(env['GEMINI_API_KEY']).toBe('AIza-test');
      expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(env['GOOGLE_CLOUD_PROJECT']).toBe('my-gcp-project');
      expect(env['ELSYNC_MASTER_KEY']).toBeUndefined();
      expect(env['DATABASE_URL']).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('CliAgentRunner — Gemini CLI (V3-11c)', () => {
  it('склеивает дельты в сообщения прогресса, итог — весь ответ, usage — GEMINI/gemini_cli', async () => {
    const mocks = makeMocks();
    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      spawnEmitting(GEMINI_STREAM),
    );

    const out = await runner.run({
      tenantId: 'owner',
      jobId: JOB_ID,
      cliAgent: geminiAgent,
      cwd: '/tmp/wt',
      args: ['-o', 'stream-json', '-p', 'x'],
      apiUrl: 'http://127.0.0.1:3000',
      jobToken: 'job-tok',
    });

    expect(out.ok).toBe(true);
    expect(out.cliSessionId).toBe('g-sess-1');
    expect(out.summary).toBe('Читаю файлы.Готово: узел создан.');
    expect(out.lastAssistantText).toBe('Готово: узел создан.');
    // Две текстовые реплики (до и после инструмента) + один tool_use — не по сообщению на дельту.
    expect(mocks.messages.map((m) => m['role'])).toEqual(['agent', 'tool', 'agent']);
    expect(mocks.messages[0]?.['content']).toEqual({ text: 'Читаю файлы.' });
    expect(mocks.messages[1]?.['content']).toMatchObject({ name: 'read_file' });
    expect(mocks.jobUpdates).toContainEqual({ cliSessionId: 'g-sess-1' });
    expect(mocks.jobUpdates).toContainEqual({ summary: 'Читаю файлы.Готово: узел создан.' });
    expect(mocks.usage.recordReportedUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'GEMINI',
        source: 'gemini_cli',
        modelId: 'gemini-2.5-pro',
        inputTokens: 1200,
        outputTokens: 300,
        cacheReadTokens: 400,
        costUsd: null,
        costSource: 'unknown',
        tier: 3,
      }),
    );
  });

  it('authMode=api_key: секрет уходит в GEMINI_API_KEY, а не в ANTHROPIC_API_KEY', async () => {
    const mocks = makeMocks();
    const capture: { env?: NodeJS.ProcessEnv } = {};
    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      spawnEmitting(GEMINI_STREAM, capture),
    );
    await runner.runReadOnlyChat({
      tenantId: 'owner',
      cliAgent: { ...geminiAgent, authMode: 'api_key', secretId: 'sec-gemini' },
      cwd: '/tmp/repo',
      args: ['-p', 'hi'],
    });
    expect(capture.env?.['GEMINI_API_KEY']).toBe('gemini-api-key-value');
    expect(capture.env?.['ANTHROPIC_API_KEY']).toBeUndefined();
  });

  it('result со статусом error → задача неуспешна с текстом ошибки', async () => {
    const mocks = makeMocks();
    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      spawnEmitting([
        JSON.stringify({
          type: 'result',
          status: 'error',
          error: { type: 'FatalAuthenticationError', message: 'Не выполнен вход в Google' },
          stats: {},
        }),
      ]),
    );
    const out = await runner.run({
      tenantId: 'owner',
      jobId: JOB_ID,
      cliAgent: geminiAgent,
      cwd: '/tmp/wt',
      args: ['-p', 'x'],
      apiUrl: 'http://127.0.0.1:3000',
      jobToken: 'job-tok',
    });
    expect(out.ok).toBe(false);
    expect(out.errorMessage).toBe('Не выполнен вход в Google');
  });
});

describe('CliAgentRunner — локальная модель из выбора пульта (V3-11c)', () => {
  it('Claude CLI с localOverride идёт в LM Studio на выбранной модели, без смены authMode агента', async () => {
    const mocks = makeMocks();
    const capture: { args?: readonly string[]; env?: NodeJS.ProcessEnv } = {};
    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      spawnEmitting(
        [
          JSON.stringify({
            type: 'result',
            is_error: false,
            result: 'ok',
            total_cost_usd: 0.5,
            usage: { input_tokens: 5, output_tokens: 2 },
          }),
        ],
        capture,
      ),
    );
    const out = await runner.run({
      tenantId: 'owner',
      jobId: JOB_ID,
      cliAgent: claudeAgent,
      cwd: '/tmp/wt',
      args: ['-p', 'x'],
      apiUrl: 'http://127.0.0.1:3000',
      jobToken: 'job-tok',
      localOverride: { providerId: 'prov-lm', modelId: 'qwen2.5-coder-32b-instruct-mlx' },
    });
    expect(out.ok).toBe(true);
    expect(capture.env?.['ANTHROPIC_BASE_URL']).toBe('http://127.0.0.1:1234');
    expect(capture.env?.['ANTHROPIC_MODEL']).toBe('qwen2.5-coder-32b-instruct-mlx');
    expect(capture.args).toEqual(['--model', 'qwen2.5-coder-32b-instruct-mlx', '-p', 'x']);
    expect(mocks.usage.recordReportedUsage).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'LM_STUDIO', costUsd: 0, tier: 1 }),
    );
  });

  it('Gemini CLI на локальной модели не запускается — понятная ошибка без spawn', async () => {
    const mocks = makeMocks();
    const spawn = vi.fn(spawnEmitting([]));
    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      spawn,
    );
    const out = await runner.run({
      tenantId: 'owner',
      jobId: JOB_ID,
      cliAgent: geminiAgent,
      cwd: '/tmp/wt',
      args: ['-p', 'x'],
      apiUrl: 'http://127.0.0.1:3000',
      jobToken: 'job-tok',
      localOverride: { providerId: 'prov-lm', modelId: 'qwen' },
    });
    expect(out.ok).toBe(false);
    expect(out.errorMessage).toBe('Локальная модель доступна только Claude CLI');
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('withGeminiAuthHint (V3-11c)', () => {
  it('отказ входа через Google → подсказка про режим «API-ключ»; прочие ошибки — без изменений', () => {
    const raw =
      'An unexpected critical error occurred: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products';
    expect(withGeminiAuthHint(raw)).toContain('«API-ключ» (GEMINI_API_KEY');
    expect(withGeminiAuthHint(raw).startsWith(raw)).toBe(true);
    expect(withGeminiAuthHint('Quota exceeded')).toBe('Quota exceeded');
  });

  it('раннер добавляет подсказку к stderr упавшего Gemini CLI', async () => {
    const mocks = makeMocks();
    const failing: CliSpawnFn = () => {
      const ee = new EventEmitter() as ChildProcess;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      ee.stdout = stdout;
      ee.stderr = stderr;
      ee.kill = vi.fn(() => true);
      queueMicrotask(() => {
        stderr.write(
          'This client is no longer supported for Gemini Code Assist for individuals.\n',
        );
        stdout.end();
        stderr.end();
        ee.emit('close', 1, null);
      });
      return ee;
    };
    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      failing,
    );
    const out = await runner.runReadOnlyChat({
      tenantId: 'owner',
      cliAgent: geminiAgent,
      cwd: '/tmp/repo',
      args: ['-p', 'q'],
    });
    expect(out.ok).toBe(false);
    expect(out.errorMessage).toContain('no longer supported');
    expect(out.errorMessage).toContain('«API-ключ»');
  });
});
