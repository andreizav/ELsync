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

export const ANTHROPIC_BASE = 'https://api.anthropic.com';
export const ANTHROPIC_VERSION = '2023-06-01';
const MAX_TOKENS = 4096;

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
          max_tokens: MAX_TOKENS,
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
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  } {
    const system = params.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const messages = params.messages.flatMap((m) =>
      m.role === 'system' ? [] : [{ role: m.role, content: m.content }],
    );
    return {
      ...(system.length > 0 && {
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      }),
      messages,
    };
  }
}
