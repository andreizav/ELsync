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

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com';

interface InteractionContent {
  type?: string;
  text?: string;
}

interface InteractionStep {
  type?: string;
  content?: InteractionContent[];
}

interface InteractionResponse {
  status?: string;
  steps?: InteractionStep[];
  errors?: Array<{ code?: string; message?: string }>;
  usage?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    total_thought_tokens?: number;
    total_cached_tokens?: number;
  };
}

/**
 * Gemini — **только Interactions API** (`POST /v1beta/interactions`, V3-17); `generateContent`
 * запрещён правилами проекта. Без SDK: REST через подменяемый `fetch`.
 * - история → шаги `user_input` / `model_output`, системная база → `system_instruction`;
 * - Structured Outputs → `response_format { type: 'text', mime_type: 'application/json', schema }`;
 * - `store: false` — состояние диалога не хранится у провайдера (окно собирает сам elsync);
 * - usage: `total_cached_tokens` входят в `total_input_tokens`, поэтому вычитаются (не платим дважды);
 *   «мысли» (`total_thought_tokens`) тарифицируются как выход.
 */
export class GeminiInteractionsAdapter {
  constructor(private readonly fetchImpl: HttpFetchLike) {}

  async complete(params: AdapterCompleteParams): Promise<AdapterCompleteResult> {
    const system = params.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const input = params.messages.flatMap((m) =>
      m.role === 'system'
        ? []
        : [
            {
              type: m.role === 'assistant' ? 'model_output' : 'user_input',
              content: [{ type: 'text', text: m.content }],
            },
          ],
    );

    const res = await llmFetch(
      this.fetchImpl,
      `${trimBase(params.baseUrl, GEMINI_BASE)}/v1beta/interactions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': params.apiKey ?? '' },
        body: JSON.stringify({
          model: params.modelId,
          input,
          ...(system.length > 0 && { system_instruction: system }),
          ...(params.schema && {
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: params.schema,
            },
          }),
          ...(params.maxOutputTokens !== undefined && {
            generation_config: { max_output_tokens: params.maxOutputTokens },
          }),
          store: false,
        }),
      },
    );
    await assertAdapterHttpResponse(res);

    const json = (await res.json()) as InteractionResponse;
    if (json.status === 'failed' || json.status === 'cancelled') {
      const first = json.errors?.[0];
      throw new FallbackableLlmError(
        'LLM_UPSTREAM_FAILED',
        `Gemini Interactions: status=${json.status}${first?.message ? ` — ${first.message}` : ''}`,
        { status: json.status, ...(first?.code && { errorCode: first.code }) },
      );
    }

    const text = (json.steps ?? [])
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => s.content ?? [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');
    const data = structuredData(text, params.schema);

    const cached = json.usage?.total_cached_tokens ?? 0;
    return {
      text,
      ...(data !== undefined && { data }),
      usage: {
        inputTokens: Math.max(0, (json.usage?.total_input_tokens ?? 0) - cached),
        outputTokens:
          (json.usage?.total_output_tokens ?? 0) + (json.usage?.total_thought_tokens ?? 0),
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
    };
  }
}
