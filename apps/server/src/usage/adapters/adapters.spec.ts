import { describe, expect, it } from 'vitest';
import { ElsyncError } from '../../common/elsync-error.js';
import type { LlmMessage } from '../../nodes/node-handler.js';
import type { HttpFetchLike } from '../llm-http.js';
import { AnthropicAdapter } from './anthropic.adapter.js';
import { GeminiInteractionsAdapter } from './gemini-interactions.adapter.js';
import { estimateInputTokens, FallbackableLlmError, parseRetryAfterMs } from './llm-adapter.js';
import { OllamaAdapter } from './ollama.adapter.js';
import { OpenAiCompatAdapter } from './openai-compat.adapter.js';

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** Фейковый `fetch`: запоминает запросы и отвечает заданным JSON. */
function mockFetch(reply: (url: string) => { status?: number; body: unknown }): {
  fetchImpl: HttpFetchLike;
  calls: Captured[];
} {
  const calls: Captured[] = [];
  const fetchImpl: HttpFetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    });
    const { status = 200, body } = reply(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetchImpl, calls };
}

const DIALOG: LlmMessage[] = [
  { role: 'system', content: 'Ты — пульт elsync.' },
  { role: 'user', content: 'Привет' },
  { role: 'assistant', content: 'Здравствуйте!' },
  { role: 'user', content: 'Сводка за день?' },
];

describe('AnthropicAdapter (V3-17): Prompt Caching и count_tokens', () => {
  it('системная база — text-блок с cache_control ephemeral, usage с кэшем', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      body: {
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Готово' }],
        usage: {
          input_tokens: 12,
          output_tokens: 3,
          cache_read_input_tokens: 900,
          cache_creation_input_tokens: 0,
        },
      },
    }));
    const result = await new AnthropicAdapter(fetchImpl).complete({
      baseUrl: null,
      apiKey: 'sk-test',
      modelId: 'claude-test',
      messages: DIALOG,
    });

    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0]?.headers['x-api-key']).toBe('sk-test');
    expect(calls[0]?.body['system']).toEqual([
      { type: 'text', text: 'Ты — пульт elsync.', cache_control: { type: 'ephemeral' } },
    ]);
    expect(calls[0]?.body['messages']).toEqual([
      { role: 'user', content: 'Привет' },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Здравствуйте!', cache_control: { type: 'ephemeral' } }],
      },
      { role: 'user', content: 'Сводка за день?' },
    ]);
    expect(result).toEqual({
      text: 'Готово',
      usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 900, cacheWriteTokens: 0 },
    });
  });

  it('без системных сообщений поле system не передаётся', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      body: { content: [{ type: 'text', text: '{"ok":true}' }] },
    }));
    const result = await new AnthropicAdapter(fetchImpl).complete({
      baseUrl: 'http://lan:1234/',
      apiKey: null,
      modelId: 'm',
      messages: [{ role: 'user', content: 'x' }],
      schema: { type: 'object' },
    });
    expect(calls[0]?.url).toBe('http://lan:1234/v1/messages');
    expect(calls[0]?.body).not.toHaveProperty('system');
    expect(result.data).toEqual({ ok: true });
  });

  it('countTokens → POST /v1/messages/count_tokens с тем же промптом', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({ body: { input_tokens: 1234 } }));
    const tokens = await new AnthropicAdapter(fetchImpl).countTokens({
      baseUrl: null,
      apiKey: 'k',
      modelId: 'claude-test',
      messages: DIALOG,
    });
    expect(tokens).toBe(1234);
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/messages/count_tokens');
    expect(calls[0]?.body).toMatchObject({ model: 'claude-test' });
    expect(calls[0]?.body).not.toHaveProperty('max_tokens');
  });

  it('refusal и 429 — кандидаты для fallback, 400 — нет', async () => {
    const refusal = mockFetch(() => ({ body: { stop_reason: 'refusal', content: [] } }));
    await expect(
      new AnthropicAdapter(refusal.fetchImpl).complete({
        baseUrl: null,
        apiKey: 'k',
        modelId: 'm',
        messages: DIALOG,
      }),
    ).rejects.toBeInstanceOf(FallbackableLlmError);

    const limited = mockFetch(() => ({ status: 429, body: { error: 'rate' } }));
    await expect(
      new AnthropicAdapter(limited.fetchImpl).complete({
        baseUrl: null,
        apiKey: 'k',
        modelId: 'm',
        messages: DIALOG,
      }),
    ).rejects.toMatchObject({ code: 'LLM_RATE_LIMITED' });

    const bad = mockFetch(() => ({ status: 400, body: { error: 'bad' } }));
    await expect(
      new AnthropicAdapter(bad.fetchImpl).countTokens({
        baseUrl: null,
        apiKey: 'k',
        modelId: 'm',
        messages: DIALOG,
      }),
    ).rejects.toBeInstanceOf(ElsyncError);
  });
});

describe('GeminiInteractionsAdapter (V3-17): только Interactions API', () => {
  it('шаги user_input/model_output, system_instruction, store=false; без generateContent', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      body: {
        status: 'completed',
        steps: [
          { type: 'thought', content: [{ type: 'text', text: 'скрыто' }] },
          { type: 'model_output', content: [{ type: 'text', text: 'Сводка: ' }] },
          { type: 'model_output', content: [{ type: 'text', text: '3 запуска' }] },
        ],
        usage: {
          total_input_tokens: 100,
          total_output_tokens: 20,
          total_thought_tokens: 5,
          total_cached_tokens: 40,
        },
      },
    }));
    const result = await new GeminiInteractionsAdapter(fetchImpl).complete({
      baseUrl: null,
      apiKey: 'g-key',
      modelId: 'gemini-flash',
      messages: DIALOG,
    });

    const call = calls[0];
    expect(call?.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(call?.url).not.toContain('generateContent');
    expect(call?.url).not.toContain('g-key');
    expect(call?.headers['x-goog-api-key']).toBe('g-key');
    expect(call?.body).toEqual({
      model: 'gemini-flash',
      system_instruction: 'Ты — пульт elsync.',
      input: [
        { type: 'user_input', content: [{ type: 'text', text: 'Привет' }] },
        { type: 'model_output', content: [{ type: 'text', text: 'Здравствуйте!' }] },
        { type: 'user_input', content: [{ type: 'text', text: 'Сводка за день?' }] },
      ],
      store: false,
    });
    expect(result).toEqual({
      text: 'Сводка: 3 запуска',
      usage: { inputTokens: 60, outputTokens: 25, cacheReadTokens: 40, cacheWriteTokens: 0 },
    });
  });

  it('Structured Outputs → response_format с JSON-схемой, ответ разобран', async () => {
    const schema = { type: 'object', properties: { n: { type: 'number' } } };
    const { fetchImpl, calls } = mockFetch(() => ({
      body: {
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: '{"n":3}' }] }],
      },
    }));
    const result = await new GeminiInteractionsAdapter(fetchImpl).complete({
      baseUrl: null,
      apiKey: 'k',
      modelId: 'm',
      messages: [{ role: 'user', content: 'n?' }],
      schema,
    });
    expect(calls[0]?.body['response_format']).toEqual({
      type: 'text',
      mime_type: 'application/json',
      schema,
    });
    expect(calls[0]?.body).not.toHaveProperty('system_instruction');
    expect(result.data).toEqual({ n: 3 });
    expect(result.usage.inputTokens).toBe(0);
  });

  it('status=failed → кандидат для fallback с текстом ошибки', async () => {
    const { fetchImpl } = mockFetch(() => ({
      body: { status: 'failed', errors: [{ code: 'quota', message: 'quota exhausted' }] },
    }));
    await expect(
      new GeminiInteractionsAdapter(fetchImpl).complete({
        baseUrl: null,
        apiKey: 'k',
        modelId: 'm',
        messages: DIALOG,
      }),
    ).rejects.toMatchObject({ code: 'LLM_UPSTREAM_FAILED', message: /quota exhausted/ });
  });
});

describe('OllamaAdapter (V3-17): /api/embed', () => {
  it('векторы по числу текстов и с ожидаемой размерностью', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      body: {
        model: 'e5',
        embeddings: [
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
        ],
      },
    }));
    const vectors = await new OllamaAdapter(fetchImpl).embed({
      baseUrl: 'http://127.0.0.1:11434/',
      modelId: 'e5',
      texts: ['a', 'b'],
      expectedDim: 3,
    });
    expect(calls[0]?.url).toBe('http://127.0.0.1:11434/api/embed');
    expect(calls[0]?.body).toEqual({ model: 'e5', input: ['a', 'b'] });
    expect(vectors).toHaveLength(2);
  });

  it('несовпадение размерности или числа векторов — ошибка, не тихая запись', async () => {
    const wrongDim = mockFetch(() => ({ body: { embeddings: [[1, 2]] } }));
    await expect(
      new OllamaAdapter(wrongDim.fetchImpl).embed({
        baseUrl: 'http://o',
        modelId: 'm',
        texts: ['a'],
        expectedDim: 768,
      }),
    ).rejects.toMatchObject({ code: 'EMBED_DIM_MISMATCH' });

    const short = mockFetch(() => ({ body: { embeddings: [[1, 2]] } }));
    await expect(
      new OllamaAdapter(short.fetchImpl).embed({
        baseUrl: 'http://o',
        modelId: 'm',
        texts: ['a', 'b'],
      }),
    ).rejects.toMatchObject({ code: 'EMBED_RESPONSE_INVALID' });
  });

  it('пустой вход — без HTTP-запроса; без baseUrl — PROVIDER_CONFIG_INVALID', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({ body: {} }));
    expect(
      await new OllamaAdapter(fetchImpl).embed({ baseUrl: null, modelId: 'm', texts: [] }),
    ).toEqual([]);
    expect(calls).toHaveLength(0);
    await expect(
      new OllamaAdapter(fetchImpl).embed({ baseUrl: null, modelId: 'm', texts: ['a'] }),
    ).rejects.toMatchObject({ code: 'PROVIDER_CONFIG_INVALID' });
  });
});

describe('estimateInputTokens & parseRetryAfterMs', () => {
  it('ASCII ≈ 4 символа/токен, кириллица ≈ 2 символа/токен', () => {
    expect(estimateInputTokens([{ role: 'user', content: 'abcde' }])).toBe(2);
    expect(estimateInputTokens([{ role: 'user', content: 'Привет' }])).toBe(3);
    expect(estimateInputTokens([])).toBe(0);
  });

  it('parseRetryAfterMs разбирает секунды и ограничивает потолком', () => {
    expect(parseRetryAfterMs('12')).toBe(12_000);
    expect(parseRetryAfterMs('999')).toBe(300_000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});

describe('OpenAiCompatAdapter: cached_tokens и max_tokens', () => {
  it('вычитает prompt_tokens_details.cached_tokens из inputTokens и передаёт max_tokens', async () => {
    const { fetchImpl, calls } = mockFetch(() => ({
      body: {
        choices: [{ message: { content: 'ok' } }],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 40,
          prompt_tokens_details: { cached_tokens: 750 },
        },
      },
    }));
    const res = await new OpenAiCompatAdapter(fetchImpl).complete({
      baseUrl: 'http://127.0.0.1:4000',
      apiKey: 'k',
      modelId: 'gpt-4o',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 512,
    });
    expect(calls[0]?.body['max_tokens']).toBe(512);
    expect(res.usage).toEqual({
      inputTokens: 250,
      outputTokens: 40,
      cacheReadTokens: 750,
      cacheWriteTokens: 0,
    });
  });
});
