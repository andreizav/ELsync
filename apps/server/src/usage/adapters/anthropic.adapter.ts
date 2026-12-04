import type { HttpFetchLike } from '../llm-http.js';
import {
  assertAdapterHttpResponse,
  FallbackableLlmError,
  llmFetch,
  structuredData,
  trimBase,
  type AdapterCompleteParams,
  type AdapterCompleteResult,
} from './llm-adapter.js';
import {
  LLM_STREAM_TIMEOUT_MS,
  parseStreamJson,
  readSseEvents,
  type LlmDeltaSink,
} from './llm-stream.js';

export const ANTHROPIC_BASE = 'https://api.anthropic.com';
export const ANTHROPIC_VERSION = '2023-06-01';
const MAX_TOKENS = 4096;

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface AnthropicTextBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

/**
 * Anthropic Messages API (V3-17):
 * - системная база уходит одним text-блоком с `cache_control: ephemeral` (Prompt Caching):
 *   повторные вызовы с тем же системным контрактом читают его из кэша (`cache_read_input_tokens`);
 * - `countTokens` — `POST /v1/messages/count_tokens` для прогноза бюджета до вызова.
 */
export class AnthropicAdapter {
  constructor(private readonly fetchImpl: HttpFetchLike) {}

  async complete(params: AdapterCompleteParams): Promise<AdapterCompleteResult> {
    const res = await llmFetch(
      this.fetchImpl,
      `${trimBase(params.baseUrl, ANTHROPIC_BASE)}/v1/messages`,
      {
        method: 'POST',
        headers: this.headers(params.apiKey),
        body: JSON.stringify({
          model: params.modelId,
          max_tokens: params.maxOutputTokens ?? MAX_TOKENS,
          ...this.promptBody(params),
          ...(params.schema && {
            output_config: { format: { type: 'json_schema', schema: params.schema } },
          }),
        }),
      },
    );
    await assertAdapterHttpResponse(res);

    const json = (await res.json()) as {
      stop_reason?: string;
      content?: Array<{ type?: string; text?: string }>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };

    if (json.stop_reason === 'refusal') {
      throw new FallbackableLlmError(
        'LLM_REFUSAL',
        `Anthropic вернул stop_reason=refusal для ${params.modelId}`,
      );
    }

    const text = (json.content ?? [])
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
    const data = structuredData(text, params.schema);
    return {
      text,
      ...(data !== undefined && { data }),
      usage: {
        inputTokens: json.usage?.input_tokens ?? 0,
        outputTokens: json.usage?.output_tokens ?? 0,
        cacheReadTokens: json.usage?.cache_read_input_tokens ?? 0,
        cacheWriteTokens: json.usage?.cache_creation_input_tokens ?? 0,
      },
    };
  }

  /**
   * V3-18: SSE `stream: true` — `message_start` (входные токены и кэш), `content_block_delta`
   * (`text_delta`), `message_delta` (`stop_reason`, выходные токены), `error`.
   */
  async completeStream(
    params: AdapterCompleteParams,
    onDelta: LlmDeltaSink,
  ): Promise<AdapterCompleteResult> {
    const res = await llmFetch(
      this.fetchImpl,
      `${trimBase(params.baseUrl, ANTHROPIC_BASE)}/v1/messages`,
      {
        method: 'POST',
        headers: this.headers(params.apiKey),
        body: JSON.stringify({
          model: params.modelId,
          max_tokens: params.maxOutputTokens ?? MAX_TOKENS,
          stream: true,
          ...this.promptBody(params),
          ...(params.schema && {
            output_config: { format: { type: 'json_schema', schema: params.schema } },
          }),
        }),
      },
      LLM_STREAM_TIMEOUT_MS,
    );
    await assertAdapterHttpResponse(res);

    let text = '';
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    for await (const evt of readSseEvents(res, 'ANTHROPIC')) {
      const chunk = parseStreamJson(evt.data, 'ANTHROPIC') as {
        type?: string;
        message?: { usage?: AnthropicUsage };
        delta?: { type?: string; text?: string; stop_reason?: string };
        usage?: AnthropicUsage;
        error?: { type?: string; message?: string };
      };
      switch (chunk.type) {
        case 'message_start': {
          const u = chunk.message?.usage;
          usage.inputTokens = u?.input_tokens ?? 0;
          usage.cacheReadTokens = u?.cache_read_input_tokens ?? 0;
          usage.cacheWriteTokens = u?.cache_creation_input_tokens ?? 0;
          usage.outputTokens = u?.output_tokens ?? 0;
          break;
        }
        case 'content_block_delta':
          if (chunk.delta?.type === 'text_delta' && chunk.delta.text) {
            text += chunk.delta.text;
            onDelta(chunk.delta.text);
          }
          break;
        case 'message_delta':
          if (chunk.delta?.stop_reason === 'refusal') {
            throw new FallbackableLlmError(
              'LLM_REFUSAL',
              `Anthropic вернул stop_reason=refusal для ${params.modelId}`,
            );
          }
          usage.outputTokens = chunk.usage?.output_tokens ?? usage.outputTokens;
          break;
        case 'error': {
          const kind = chunk.error?.type ?? 'error';
          const message = `Anthropic stream: ${kind}: ${chunk.error?.message ?? ''}`.slice(0, 300);
          if (kind === 'overloaded_error' || kind === 'api_error' || kind === 'rate_limit_error') {
            throw new FallbackableLlmError('LLM_UPSTREAM_5XX', message);
          }
          throw new FallbackableLlmError('LLM_STREAM_ERROR', message);
        }
        default:
          break;
      }
    }
    const data = structuredData(text, params.schema);
    return { text, ...(data !== undefined && { data }), usage };
  }

  /** Точный прогноз входных токенов (`/v1/messages/count_tokens`), без вызова модели. */
  async countTokens(params: Omit<AdapterCompleteParams, 'schema'>): Promise<number> {
    const res = await llmFetch(
      this.fetchImpl,
      `${trimBase(params.baseUrl, ANTHROPIC_BASE)}/v1/messages/count_tokens`,
      {
        method: 'POST',
        headers: this.headers(params.apiKey),
        body: JSON.stringify({ model: params.modelId, ...this.promptBody(params) }),
      },
    );
    await assertAdapterHttpResponse(res);
    const json = (await res.json()) as { input_tokens?: number };
    return typeof json.input_tokens === 'number' ? json.input_tokens : 0;
  }

  private headers(apiKey: string | null): Record<string, string> {
    return {
      'content-type': 'application/json',
      'x-api-key': apiKey ?? '',
      'anthropic-version': ANTHROPIC_VERSION,
    };
  }

  private promptBody(params: Pick<AdapterCompleteParams, 'messages'>): {
    system?: AnthropicTextBlock[];
    messages: Array<{ role: 'user' | 'assistant'; content: string | AnthropicTextBlock[] }>;
  } {
    const system = params.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const turns = params.messages.flatMap((m) =>
      m.role === 'system' ? [] : [{ role: m.role, content: m.content }],
    );
    const messages: Array<{
      role: 'user' | 'assistant';
      content: string | AnthropicTextBlock[];
    }> = turns.map((m, idx) =>
      turns.length >= 3 && idx === turns.length - 2
        ? {
            role: m.role,
            content: [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }],
          }
        : m,
    );
    return {
      ...(system.length > 0 && {
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      }),
      messages,
    };
  }
}
