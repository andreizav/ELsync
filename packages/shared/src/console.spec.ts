import { describe, expect, it } from 'vitest';
import { PostChatMessageRequestSchema } from './chat.js';
import {
  PROJECT_CONSOLE_CONTEXT,
  consoleContextKey,
  consoleScreenId,
  contextWindowFor,
  DEFAULT_CONTEXT_WINDOW,
  estimateTokens,
  isChatCapableModelId,
  modelProfileFor,
} from './console-core.js';
import {
  ConsoleContextSchema,
  ConsoleRemoteCommandSchema,
  ConsoleScreenSchema,
} from './console.js';

const WF = '01937a5e-0001-7000-8000-000000000001';
const RUN = '01937a5e-0002-7000-8000-000000000002';
const SNAP = '01937a5e-0003-7000-8000-000000000003';

describe('ConsoleContext (V3-11a)', () => {
  it('PROJECT без сценария валиден, WORKFLOW/NODE требуют ссылок', () => {
    expect(ConsoleContextSchema.parse(PROJECT_CONSOLE_CONTEXT)).toEqual(PROJECT_CONSOLE_CONTEXT);
    expect(
      ConsoleContextSchema.safeParse({ surface: 'workflow', scopeType: 'WORKFLOW' }).success,
    ).toBe(false);
    expect(
      ConsoleContextSchema.safeParse({ surface: 'node', scopeType: 'NODE', workflowId: WF })
        .success,
    ).toBe(false);
    expect(
      ConsoleContextSchema.safeParse({
        surface: 'node',
        scopeType: 'NODE',
        workflowId: WF,
        nodeId: 'n1',
      }).success,
    ).toBe(true);
  });

  it('ключ треда: подраздел не дробит разговор, сценарий/узел — дробят', () => {
    const settingsA = { surface: 'settings', scopeType: 'PROJECT', section: 'providers' } as const;
    const settingsB = { ...settingsA, section: 'models' } as const;
    expect(consoleContextKey(settingsA)).toBe(consoleContextKey(settingsB));
    expect(consoleContextKey(PROJECT_CONSOLE_CONTEXT)).not.toBe(consoleContextKey(settingsA));
    expect(consoleContextKey({ surface: 'workflow', scopeType: 'WORKFLOW', workflowId: WF })).toBe(
      `workflow:${WF}`,
    );
    expect(
      consoleContextKey({ surface: 'node', scopeType: 'NODE', workflowId: WF, nodeId: 'n1' }),
    ).toBe(`node:${WF}:n1`);
  });

  it('контекст уходит в тело сообщения чата опционально и строго', () => {
    expect(
      PostChatMessageRequestSchema.parse({ text: 'x', context: PROJECT_CONSOLE_CONTEXT }).context,
    ).toEqual(PROJECT_CONSOLE_CONTEXT);
    expect(
      PostChatMessageRequestSchema.safeParse({
        text: 'x',
        context: { ...PROJECT_CONSOLE_CONTEXT, extra: 1 },
      }).success,
    ).toBe(false);
  });
});

describe('ConsoleScreen (V3-11a)', () => {
  it('стабильные id вкладок', () => {
    expect(consoleScreenId({ kind: 'chat' })).toBe('chat');
    expect(consoleScreenId({ kind: 'settings', section: 'providers' })).toBe('settings:providers');
    expect(
      consoleScreenId({
        kind: 'node',
        workflowId: WF,
        nodeId: 'wa',
        nodeKey: 'whatsapp.baileys.trigger',
      }),
    ).toBe(`node:${WF}:wa`);
    expect(
      consoleScreenId({
        kind: 'data',
        title: 'Шаг 2',
        source: { type: 'run_snapshot', workflowRunId: RUN, snapshotId: SNAP },
      }),
    ).toBe(`data:${RUN}:${SNAP}`);
  });

  it('неизвестный раздел настроек и лишние поля отклоняются', () => {
    expect(ConsoleScreenSchema.safeParse({ kind: 'settings', section: 'secrets' }).success).toBe(
      false,
    );
    expect(ConsoleScreenSchema.safeParse({ kind: 'chat', extra: true }).success).toBe(false);
  });

  it('команда удалённому пульту — открыть экран или сменить контекст', () => {
    expect(
      ConsoleRemoteCommandSchema.safeParse({ type: 'open_screen', screen: { kind: 'chat' } })
        .success,
    ).toBe(true);
    expect(
      ConsoleRemoteCommandSchema.safeParse({
        type: 'set_context',
        context: PROJECT_CONSOLE_CONTEXT,
      }).success,
    ).toBe(true);
    expect(ConsoleRemoteCommandSchema.safeParse({ type: 'navigate', url: '/' }).success).toBe(
      false,
    );
  });
});

describe('isChatCapableModelId', () => {
  it('отсекает эмбеддинги/STT/rerank, пропускает чат-модели', () => {
    for (const id of [
      'text-embedding-nomic-embed-text-v1.5',
      'nomic-embed-text:latest',
      'multilingual-e5-base',
      'bge-m3',
      'whisper-large-v3',
      'jina-reranker-v2',
    ]) {
      expect(isChatCapableModelId(id), id).toBe(false);
    }
    for (const id of [
      'qwen2.5-coder-32b-instruct-mlx',
      'hermes-4-70b-mlx',
      'claude-sonnet-5-5',
      'llama3.1:8b',
      'gemini-3-flash',
    ]) {
      expect(isChatCapableModelId(id), id).toBe(true);
    }
  });
});

describe('V3-11b: окно контекста и оценка токенов', () => {
  it('значение провайдера важнее оценки; семейства моделей; запасное значение', () => {
    expect(contextWindowFor('qwen2.5-coder-32b-instruct-mlx', 32_768)).toBe(32_768);
    expect(contextWindowFor('claude-sonnet-5-5')).toBe(200_000);
    expect(contextWindowFor('gemini-3-flash')).toBe(1_000_000);
    expect(contextWindowFor('hermes-4-70b-mlx')).toBe(131_072);
    expect(contextWindowFor('my-tiny-model', null)).toBe(DEFAULT_CONTEXT_WINDOW);
  });

  it('оценка токенов: пусто — 0, латиница ~4 символа, кириллица плотнее', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcdefgh')).toBe(2);
    expect(estimateTokens('привет')).toBeGreaterThan(estimateTokens('privet'));
  });
});

describe('modelProfileFor — класс и цена модели для пикера', () => {
  it.each([
    ['claude-opus-5-5', 'flagship', 3],
    ['claude-fable-5-2', 'flagship', 3],
    ['claude-sonnet-5-5', 'balanced', 2],
    ['claude-haiku-5-5', 'fast', 1],
    ['gemini-4-neon-high', 'flagship', 3],
    ['gemini-4-carbon-medium', 'balanced', 2],
    ['gemini-2.5-flash', 'fast', 1],
    ['gemini-2.5-pro', 'flagship', 3],
    ['gpt-5', 'flagship', 3],
    ['gpt-5-mini', 'fast', 1],
    ['o3', 'reasoning', 3],
    ['deepseek-r1', 'reasoning', 3],
    ['llama-3.1-8b-instruct', 'fast', 1],
  ] as const)('%s → %s', (id, tier, cost) => {
    expect(modelProfileFor(id)).toEqual({ tier, cost });
  });

  it('локальный провайдер — бесплатно и вне зависимости от id', () => {
    expect(modelProfileFor('qwen3-235b', { local: true })).toEqual({ tier: 'local', cost: 0 });
  });
});
