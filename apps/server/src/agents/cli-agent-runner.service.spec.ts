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
  parseStreamJsonLine,
  toAnthropicBaseUrl,
  type CliSpawnFn,
} from './cli-agent-runner.service.js';

describe('buildCliChildEnv', () => {
  it('очищает env до allowlist и передаёт ANTHROPIC_API_KEY только если задан', () => {
    vi.stubEnv('ELSYNC_MASTER_KEY', 'super-secret-master-key');
    vi.stubEnv('DATABASE_URL', 'postgresql://user:pass@localhost:5432/db');
    vi.stubEnv('ELSYNC_CLAUDE_HOME', '/var/lib/claude-home');
    vi.stubEnv('USER', 'alice');
    vi.stubEnv('LOGNAME', 'alice');
    vi.stubEnv('TMPDIR', '');
    vi.stubEnv('LANG', '');
    try {
      const subEnv = buildCliChildEnv({
        apiUrl: 'http://127.0.0.1:3000',
        jobToken: 'tok-123',
      });
      expect(Object.keys(subEnv).sort()).toEqual([
        'ELSYNC_API_URL',
        'ELSYNC_JOB_TOKEN',
        'HOME',
        'LOGNAME',
        'PATH',
        'USER',
      ]);
      expect(subEnv['HOME']).toBe('/var/lib/claude-home');
      expect(subEnv['USER']).toBe('alice');
      expect(subEnv['ELSYNC_MASTER_KEY']).toBeUndefined();
      expect(subEnv['DATABASE_URL']).toBeUndefined();
      expect(subEnv['ANTHROPIC_API_KEY']).toBeUndefined();

      const apiKeyEnv = buildCliChildEnv({
        apiUrl: 'http://127.0.0.1:3000',
        jobToken: 'tok-123',
        anthropicApiKey: 'sk-ant-test-key',
      });
      expect(apiKeyEnv['ANTHROPIC_API_KEY']).toBe('sk-ant-test-key');

      const chatEnv = buildCliChildEnv({});
      expect(Object.keys(chatEnv).sort()).toEqual(['HOME', 'LOGNAME', 'PATH', 'USER']);
      expect(chatEnv['ELSYNC_JOB_TOKEN']).toBeUndefined();
      expect(chatEnv['ELSYNC_API_URL']).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('parseStreamJsonLine', () => {
  it('разбирает system/init, assistant (text + tool_use), result и игнорирует неизвестные строки', () => {
    expect(parseStreamJsonLine('   ')).toEqual({ kind: 'ignore' });
    expect(parseStreamJsonLine('not-json')).toEqual({ kind: 'invalid_json', raw: 'not-json' });
    expect(parseStreamJsonLine('{"type":"rate_limit_event","ok":true}')).toEqual({
      kind: 'unknown',
      eventType: 'rate_limit_event',
    });

    expect(
      parseStreamJsonLine(
        JSON.stringify({
          type: 'system',
          subtype: 'init',
          session_id: 'sess-abc',
          model: 'claude-sonnet-4-5',
        }),
      ),
    ).toEqual({ kind: 'init', sessionId: 'sess-abc', model: 'claude-sonnet-4-5' });

    expect(
      parseStreamJsonLine(
        JSON.stringify({
          type: 'assistant',
          session_id: 'sess-abc',
          message: {
            content: [
              { type: 'text', text: 'Working' },
              { type: 'tool_use', id: 't1', name: 'Read', input: { path: 'a.ts' } },
            ],
          },
        }),
      ),
    ).toEqual({
      kind: 'assistant',
      sessionId: 'sess-abc',
      blocks: [
        { type: 'text', text: 'Working' },
        { type: 'tool_use', id: 't1', name: 'Read', input: { path: 'a.ts' } },
      ],
    });

    expect(
      parseStreamJsonLine(
        JSON.stringify({
          type: 'result',
          is_error: false,
          result: 'Done',
          session_id: 'sess-abc',
          total_cost_usd: 0.015,
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            cache_read_input_tokens: 20,
            cache_creation_input_tokens: 10,
          },
          modelUsage: { 'claude-sonnet-4-5': {} },
        }),
      ),
    ).toEqual({
      kind: 'result',
      sessionId: 'sess-abc',
      isError: false,
      resultText: 'Done',
      modelId: 'claude-sonnet-4-5',
      totalCostUsd: 0.015,
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 20,
      cacheWriteTokens: 10,
    });
  });
});

describe('CliAgentRunner', () => {
  const baseAgent: CliAgent = {
    id: 'agent-1',
    tenantId: 'owner',
    type: 'CLAUDE_CLI',
    binPath: '/usr/bin/claude',
    version: null,
    isDefault: true,
    authMode: 'api_key',
    secretId: 'sec-1',
    localProviderId: null,
    localModelId: null,
    lastCheckAt: null,
    lastCheckOk: null,
    lastCheckOutput: null,
    chatAccess: null,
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
            id: `01937a5e-0001-7000-8000-00000000000${messages.length + 1}`,
            createdAt: new Date('2026-11-29T10:00:00.000Z'),
            ...data,
          };
          messages.push(row);
          return row;
        }),
      },
    } as unknown as PrismaService;

    const secrets = {
      reveal: vi.fn(async () => new SecretValue('sk-ant-decrypted-api-key')),
    } as unknown as SecretsService;

    const usage = {
      recordReportedUsage: vi.fn(async () => ({ id: 'usage-1' })),
    } as unknown as UsageService;

    const realtime = {
      publish: vi.fn(),
    } as unknown as RealtimeService;

    return { prisma, secrets, usage, realtime, messages, jobUpdates };
  }

  it('парсит stream-json чанки с разрывами строк, сохраняет cliSessionId, usage и сообщения', async () => {
    const mocks = makeMocks();
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    const fakeSpawn: CliSpawnFn = (_cmd, _args, options) => {
      capturedEnv = options.env;
      const ee = new EventEmitter() as ChildProcess;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      ee.stdout = stdout;
      ee.stderr = stderr;
      ee.kill = vi.fn(() => true);

      queueMicrotask(() => {
        const init = JSON.stringify({
          type: 'system',
          subtype: 'init',
          session_id: 'sess-chunk-1',
        });
        // Разрываем строку пополам между чанками
        stdout.write(init.slice(0, 15));
        stdout.write(`${init.slice(15)}\n`);
        stdout.write('bad json line\n');
        stdout.write(
          `${JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'Привет' }] },
          })}\n`,
        );
        stdout.write(
          `${JSON.stringify({
            type: 'result',
            is_error: false,
            result: 'Готово',
            total_cost_usd: 0.0025,
            usage: { input_tokens: 10, output_tokens: 5 },
          })}\n`,
        );
        stdout.end();
        stderr.end();
        ee.emit('close', 0, null);
      });

      return ee;
    };

    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      fakeSpawn,
    );

    const out = await runner.run({
      tenantId: 'owner',
      jobId: '01937a5e-0001-7000-8000-000000000099',
      cliAgent: baseAgent,
      cwd: '/tmp/wt',
      args: ['-p', 'hi'],
      apiUrl: 'http://127.0.0.1:3000',
      jobToken: 'job-tok',
    });

    expect(out.ok).toBe(true);
    expect(out.cliSessionId).toBe('sess-chunk-1');
    expect(out.tokenUsageId).toBe('usage-1');
    expect(capturedEnv?.['ANTHROPIC_API_KEY']).toBe('sk-ant-decrypted-api-key');
    expect(mocks.jobUpdates).toContainEqual({ cliSessionId: 'sess-chunk-1' });
    expect(mocks.usage.recordReportedUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        costUsd: 0.0025,
        costSource: 'reported',
        inputTokens: 10,
        outputTokens: 5,
      }),
    );
    expect(mocks.messages).toHaveLength(1);
    expect(mocks.realtime.publish).toHaveBeenCalledWith(
      'owner',
      'agent.message',
      expect.objectContaining({ role: 'agent', kind: 'progress' }),
      { jobId: '01937a5e-0001-7000-8000-000000000099' },
    );
  });

  it('при таймауте шлёт SIGTERM и эскалирует до SIGKILL после grace-интервала', async () => {
    const mocks = makeMocks();
    const signals: Array<NodeJS.Signals | number | undefined> = [];

    const fakeSpawn: CliSpawnFn = () => {
      const ee = new EventEmitter() as ChildProcess;
      ee.stdout = new PassThrough();
      ee.stderr = new PassThrough();
      ee.kill = vi.fn((sig?: NodeJS.Signals | number) => {
        signals.push(sig);
        if (sig === 'SIGKILL') {
          ee.emit('close', null, 'SIGKILL');
        }
        return true;
      });
      return ee;
    };

    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      fakeSpawn,
    );

    const out = await runner.run({
      tenantId: 'owner',
      jobId: 'job-timeout',
      cliAgent: { ...baseAgent, authMode: 'subscription_login', secretId: null },
      cwd: '/tmp/wt',
      args: ['-p', 'hang'],
      apiUrl: 'http://127.0.0.1:3000',
      jobToken: 'job-tok',
      timeoutMs: 30,
      killGraceMs: 40,
    });

    expect(out.ok).toBe(false);
    expect(out.timedOut).toBe(true);
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('runReadOnlyChat не пишет в agentJob/agentMessage и сохраняет usage с agentJobId=null', async () => {
    const mocks = makeMocks();
    let capturedEnv: NodeJS.ProcessEnv | undefined;

    const fakeSpawn: CliSpawnFn = (_cmd, _args, options) => {
      capturedEnv = options.env;
      const ee = new EventEmitter() as ChildProcess;
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      ee.stdout = stdout;
      ee.stderr = stderr;
      ee.kill = vi.fn(() => true);

      queueMicrotask(() => {
        stdout.write(
          `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'chat-sess-1' })}\n`,
        );
        stdout.write(
          `${JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'Read-only ответ' }] },
          })}\n`,
        );
        stdout.write(
          `${JSON.stringify({
            type: 'result',
            is_error: false,
            result: 'Read-only ответ',
            total_cost_usd: 0.0011,
            usage: { input_tokens: 20, output_tokens: 10 },
          })}\n`,
        );
        stdout.end();
        stderr.end();
        ee.emit('close', 0, null);
      });

      return ee;
    };

    const runner = new CliAgentRunner(
      mocks.prisma,
      mocks.secrets,
      mocks.usage,
      mocks.realtime,
      fakeSpawn,
    );

    const out = await runner.runReadOnlyChat({
      tenantId: 'owner',
      cliAgent: { ...baseAgent, authMode: 'subscription_login', secretId: null },
      cwd: '/tmp/repo',
      args: ['-p', 'вопрос', '--permission-mode', 'plan'],
      routineId: '01937a5e-0001-7000-8000-000000000010',
    });

    expect(out.ok).toBe(true);
    expect(out.replyText).toBe('Read-only ответ');
    expect(out.tokenUsageId).toBe('usage-1');
    expect(capturedEnv?.['ELSYNC_JOB_TOKEN']).toBeUndefined();
    expect(capturedEnv?.['ELSYNC_API_URL']).toBeUndefined();
    expect(mocks.jobUpdates).toHaveLength(0);
    expect(mocks.messages).toHaveLength(0);
    expect(mocks.usage.recordReportedUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        agentJobId: null,
        routineId: '01937a5e-0001-7000-8000-000000000010',
        costSource: 'reported',
        costUsd: 0.0011,
      }),
    );
  });

  describe('authMode = local_provider', () => {
    const localAgent: CliAgent = {
      ...baseAgent,
      authMode: 'local_provider',
      secretId: null,
      localProviderId: 'prov-lm',
      localModelId: 'qwen2.5-coder-32b',
    };

    function successSpawn(capture: { env?: NodeJS.ProcessEnv; args?: readonly string[] }) {
      const fakeSpawn: CliSpawnFn = (_cmd, args, options) => {
        capture.env = options.env;
        capture.args = args;
        const ee = new EventEmitter() as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        ee.stdout = stdout;
        ee.stderr = stderr;
        ee.kill = vi.fn(() => true);
        queueMicrotask(() => {
          stdout.write(
            `${JSON.stringify({
              type: 'result',
              is_error: false,
              result: 'ok',
              total_cost_usd: 0.42,
              usage: { input_tokens: 7, output_tokens: 3 },
            })}\n`,
          );
          stdout.end();
          stderr.end();
          ee.emit('close', 0, null);
        });
        return ee;
      };
      return fakeSpawn;
    }

    function withProvider(
      mocks: ReturnType<typeof makeMocks>,
      provider: Record<string, unknown> | null,
    ): void {
      (mocks.prisma as unknown as Record<string, unknown>)['aiProvider'] = {
        findFirst: vi.fn(async () => provider),
      };
    }

    it('направляет Claude CLI в LM Studio: ANTHROPIC_BASE_URL, --model, без ключа Anthropic, $0', async () => {
      const mocks = makeMocks();
      withProvider(mocks, {
        type: 'LM_STUDIO',
        baseUrl: 'http://127.0.0.1:1234/v1/',
        enabled: true,
        secretId: null,
      });
      const capture: { env?: NodeJS.ProcessEnv; args?: readonly string[] } = {};
      const runner = new CliAgentRunner(
        mocks.prisma,
        mocks.secrets,
        mocks.usage,
        mocks.realtime,
        successSpawn(capture),
      );

      const out = await runner.run({
        tenantId: 'owner',
        jobId: 'job-local',
        cliAgent: localAgent,
        cwd: '/tmp/wt',
        args: [
          '-p',
          'build',
          '--output-format',
          'stream-json',
          '--verbose',
          '--model',
          'claude-sonnet-5-5',
        ],
        apiUrl: 'http://127.0.0.1:3000',
        jobToken: 'job-tok',
        explicitModelId: 'claude-sonnet-5-5',
      });

      expect(out.ok).toBe(true);
      expect(capture.env?.['ANTHROPIC_BASE_URL']).toBe('http://127.0.0.1:1234');
      expect(capture.env?.['ANTHROPIC_AUTH_TOKEN']).toBe('local');
      expect(capture.env?.['ANTHROPIC_SMALL_FAST_MODEL']).toBe('qwen2.5-coder-32b');
      expect(capture.env?.['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(capture.args).toEqual([
        '-p',
        'build',
        '--output-format',
        'stream-json',
        '--verbose',
        '--model',
        'qwen2.5-coder-32b',
      ]);
      expect(mocks.secrets.reveal).not.toHaveBeenCalled();
      expect(mocks.usage.recordReportedUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'LM_STUDIO',
          modelId: 'qwen2.5-coder-32b',
          costUsd: 0,
          costSource: 'reported',
        }),
      );
    });

    it('явно выбранная локальная модель (чат) важнее модели агента; ключ провайдера — из секрета', async () => {
      const mocks = makeMocks();
      withProvider(mocks, {
        type: 'OLLAMA',
        baseUrl: 'http://127.0.0.1:11434',
        enabled: true,
        secretId: 'sec-ollama',
      });
      const capture: { env?: NodeJS.ProcessEnv; args?: readonly string[] } = {};
      const runner = new CliAgentRunner(
        mocks.prisma,
        mocks.secrets,
        mocks.usage,
        mocks.realtime,
        successSpawn(capture),
      );

      await runner.runReadOnlyChat({
        tenantId: 'owner',
        cliAgent: localAgent,
        cwd: '/tmp/repo',
        args: ['-p', 'hi', '--output-format', 'stream-json', '--verbose'],
        explicitModelId: 'hermes-4-70b',
        routineId: null,
      });

      expect(capture.args).toContain('hermes-4-70b');
      expect(capture.env?.['ANTHROPIC_MODEL']).toBe('hermes-4-70b');
      expect(capture.env?.['ANTHROPIC_AUTH_TOKEN']).toBe('sk-ant-decrypted-api-key');
    });

    it('выключенный или отсутствующий провайдер — ошибка без запуска процесса', async () => {
      for (const provider of [
        null,
        { type: 'LM_STUDIO', baseUrl: 'http://127.0.0.1:1234', enabled: false, secretId: null },
        { type: 'OPENAI_COMPAT', baseUrl: 'http://x', enabled: true, secretId: null },
      ]) {
        const mocks = makeMocks();
        withProvider(mocks, provider);
        const spawnFn = vi.fn<CliSpawnFn>();
        const runner = new CliAgentRunner(
          mocks.prisma,
          mocks.secrets,
          mocks.usage,
          mocks.realtime,
          spawnFn,
        );
        const out = await runner.run({
          tenantId: 'owner',
          jobId: 'job-x',
          cliAgent: localAgent,
          cwd: '/tmp/wt',
          args: ['-p', 'x'],
          apiUrl: 'http://127.0.0.1:3000',
          jobToken: 'job-tok',
        });
        expect(out.ok).toBe(false);
        expect(out.errorMessage).toMatch(/Локальный провайдер/);
        expect(spawnFn).not.toHaveBeenCalled();
      }
    });
  });
});

describe('toAnthropicBaseUrl', () => {
  it('срезает хвостовые / и /v1', () => {
    expect(toAnthropicBaseUrl('http://127.0.0.1:1234/v1/')).toBe('http://127.0.0.1:1234');
    expect(toAnthropicBaseUrl(' http://127.0.0.1:11434 ')).toBe('http://127.0.0.1:11434');
  });
});

describe('CliAgentRunner budget check', () => {
  it('блокирует запуск CLI до spawn при исчерпанном бюджете', async () => {
    const spawnFn = vi.fn<CliSpawnFn>();
    const fakeBudgets = {
      prepare: vi.fn().mockResolvedValue({ tenantId: 'owner', windows: [] }),
      decide: vi.fn().mockImplementation(() => {
        throw new Error('TOKEN_BUDGET_EXCEEDED');
      }),
      remainingCostUsd: vi.fn().mockReturnValue(null),
      afterCall: vi.fn(),
      notifyLocalSwitch: vi.fn(),
    };
    const runner = new CliAgentRunner(
      {} as PrismaService,
      {} as SecretsService,
      {} as UsageService,
      {} as RealtimeService,
      spawnFn,
      undefined,
      fakeBudgets as never,
    );
    await expect(
      runner.run({
        tenantId: 'owner',
        jobId: 'job-budget-1',
        cliAgent: {
          id: 'cli-1',
          tenantId: 'owner',
          type: 'CLAUDE_CLI',
          name: 'Claude',
          binPath: 'claude',
          authMode: 'subscription_login',
          secretId: null,
          localProviderId: null,
          localModelId: null,
          enabled: true,
          version: '2.1.0',
          lastCheckAt: null,
          lastCheckOk: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as CliAgent,
        cwd: '/tmp/wt',
        args: ['-p', 'test'],
        apiUrl: 'http://127.0.0.1:3000',
        jobToken: 'tok',
      }),
    ).rejects.toThrow('TOKEN_BUDGET_EXCEEDED');
    expect(spawnFn).not.toHaveBeenCalled();
  });
});
