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

/** OpenAI-совместимый `/v1/chat/completions` (LAN-серверы, прокси). */
export class OpenAiCompatAdapter {
  constructor(private readonly fetchImpl: HttpFetchLike) {}

  async complete(params: AdapterCompleteParams): Promise<AdapterCompleteResult> {
    const base = requireProviderBaseUrl(params.baseUrl, 'OPENAI_COMPAT');
    const res = await llmFetch(this.fetchImpl, `${base}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(params.apiKey && { authorization: `Bearer ${params.apiKey}` }),
      },
      body: JSON.stringify({
        model: params.modelId,
        messages: params.messages,
        ...(params.schema && {
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'output', schema: params.schema, strict: true },
          },
        }),
      }),
    });
    await assertAdapterHttpResponse(res);
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; refusal?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = json.choices?.[0]?.message;
    if (choice?.refusal) {
      throw new FallbackableLlmError('LLM_REFUSAL', choice.refusal);
    }
    const text = choice?.content ?? '';
    const data = structuredData(text, params.schema);
    return {
      text,
      ...(data !== undefined && { data }),
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  }
}
