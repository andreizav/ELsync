import type { HttpFetchLike } from '../llm-http.js';
import {
  assertAdapterHttpResponse,
  FallbackableLlmError,
  llmFetch,
  requireProviderBaseUrl,
  structuredData,
  type AdapterCompleteParams,
  type AdapterCompleteResult,
} from './llm-adapter.js';
import {
  LLM_STREAM_TIMEOUT_MS,
  parseStreamJson,
  readSseEvents,
  type LlmDeltaSink,
} from './llm-stream.js';

/** OpenAI-совместимый `/v1/chat/completions` (LAN-серверы, прокси). */
export class OpenAiCompatAdapter {
  constructor(private readonly fetchImpl: HttpFetchLike) {}

  async complete(params: AdapterCompleteParams): Promise<AdapterCompleteResult> {
    const res = await this.post(params, {});
    await assertAdapterHttpResponse(res);
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; refusal?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const choice = json.choices?.[0]?.message;
    if (choice?.refusal) {
      throw new FallbackableLlmError('LLM_REFUSAL', choice.refusal);
    }
    const text = choice?.content ?? '';
    const data = structuredData(text, params.schema);
    const promptTokens = json.usage?.prompt_tokens ?? 0;
    const cached = json.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    return {
      text,
      ...(data !== undefined && { data }),
      usage: {
        inputTokens: Math.max(0, promptTokens - cached),
        outputTokens: json.usage?.completion_tokens ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
    };
  }

  /**
   * V3-18: SSE `stream: true` + `stream_options.include_usage` — дельты `choices[0].delta.content`,
   * usage приходит последним чанком.
   */
  async completeStream(
    params: AdapterCompleteParams,
    onDelta: LlmDeltaSink,
  ): Promise<AdapterCompleteResult> {
    const res = await this.post(
      params,
      { stream: true, stream_options: { include_usage: true } },
      LLM_STREAM_TIMEOUT_MS,
    );
    await assertAdapterHttpResponse(res);
    let text = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    for await (const evt of readSseEvents(res, 'OPENAI_COMPAT')) {
      if (evt.data === '[DONE]') break;
      const chunk = parseStreamJson(evt.data, 'OPENAI_COMPAT') as {
        choices?: Array<{ delta?: { content?: string | null; refusal?: string | null } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        } | null;
      };
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.refusal) throw new FallbackableLlmError('LLM_REFUSAL', delta.refusal);
      if (delta?.content) {
        text += delta.content;
        onDelta(delta.content);
      }
      if (chunk.usage) {
        const promptTokens = chunk.usage.prompt_tokens ?? 0;
        const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
        cacheReadTokens = cached;
        inputTokens = Math.max(0, promptTokens - cached);
        outputTokens = chunk.usage.completion_tokens ?? outputTokens;
      }
    }
    const data = structuredData(text, params.schema);
    return {
      text,
      ...(data !== undefined && { data }),
      usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 },
    };
  }

  private post(
    params: AdapterCompleteParams,
    extra: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<Response> {
    const base = requireProviderBaseUrl(params.baseUrl, 'OPENAI_COMPAT');
    return llmFetch(
      this.fetchImpl,
      `${base}/v1/chat/completions`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(params.apiKey && { authorization: `Bearer ${params.apiKey}` }),
        },
        body: JSON.stringify({
          model: params.modelId,
          messages: params.messages,
          ...(params.maxOutputTokens !== undefined && { max_tokens: params.maxOutputTokens }),
          ...(params.schema && {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'output', schema: params.schema, strict: true },
            },
          }),
          ...extra,
        }),
      },
      timeoutMs,
    );
  }
}
