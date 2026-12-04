import { ElsyncError } from '../../common/elsync-error.js';
import type { HttpFetchLike } from '../llm-http.js';
import {
  assertAdapterHttpResponse,
  llmFetch,
  requireProviderBaseUrl,
  structuredData,
  type AdapterCompleteParams,
  type AdapterCompleteResult,
} from './llm-adapter.js';
import { LLM_STREAM_TIMEOUT_MS, readNdjson, type LlmDeltaSink } from './llm-stream.js';

const EMBED_TIMEOUT_MS = 120_000;

/** Ollama (LAN, $0): `/api/chat` со Structured Outputs через `format`, эмбеддинги — `/api/embed`. */
export class OllamaAdapter {
  constructor(private readonly fetchImpl: HttpFetchLike) {}

  async complete(params: AdapterCompleteParams): Promise<AdapterCompleteResult> {
    const base = requireProviderBaseUrl(params.baseUrl, 'OLLAMA');
    const res = await llmFetch(this.fetchImpl, `${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: params.modelId,
        messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
        stream: false,
        ...(params.maxOutputTokens !== undefined && {
          options: { num_predict: params.maxOutputTokens },
        }),
        ...(params.schema && { format: params.schema }),
      }),
    });
    await assertAdapterHttpResponse(res);
    const json = (await res.json()) as {
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const text = json.message?.content ?? '';
    const data = structuredData(text, params.schema);
    return {
      text,
      ...(data !== undefined && { data }),
      usage: {
        inputTokens: json.prompt_eval_count ?? 0,
        outputTokens: json.eval_count ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  }

  /** V3-18: `/api/chat` со `stream: true` — NDJSON, счётчики токенов в последнем чанке (`done`). */
  async completeStream(
    params: AdapterCompleteParams,
    onDelta: LlmDeltaSink,
  ): Promise<AdapterCompleteResult> {
    const base = requireProviderBaseUrl(params.baseUrl, 'OLLAMA');
    const res = await llmFetch(
      this.fetchImpl,
      `${base}/api/chat`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: params.modelId,
          messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
          stream: true,
          ...(params.maxOutputTokens !== undefined && {
            options: { num_predict: params.maxOutputTokens },
          }),
          ...(params.schema && { format: params.schema }),
        }),
      },
      LLM_STREAM_TIMEOUT_MS,
    );
    await assertAdapterHttpResponse(res);
    let text = '';
    let inputTokens = 0;
    let outputTokens = 0;
    for await (const raw of readNdjson(res, 'OLLAMA')) {
      const chunk = raw as {
        message?: { content?: string };
        done?: boolean;
        error?: string;
        prompt_eval_count?: number;
        eval_count?: number;
      };
      if (chunk.error) {
        throw new ElsyncError(
          'LLM_REQUEST_FAILED',
          `Ollama: ${chunk.error.slice(0, 300)}`,
          undefined,
          { status: 502 },
        );
      }
      const delta = chunk.message?.content ?? '';
      if (delta) {
        text += delta;
        onDelta(delta);
      }
      if (chunk.done) {
        inputTokens = chunk.prompt_eval_count ?? 0;
        outputTokens = chunk.eval_count ?? 0;
      }
    }
    const data = structuredData(text, params.schema);
    return {
      text,
      ...(data !== undefined && { data }),
      usage: { inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
    };
  }

  /**
   * `POST /api/embed { model, input: string[] }` → `{ embeddings: number[][] }`.
   * Число векторов обязано совпасть с числом текстов, размерность — с `expectedDim` (если задана):
   * смена модели = новая коллекция Qdrant, а не тихая запись векторов другой размерности.
   */
  async embed(params: {
    baseUrl: string | null;
    modelId: string;
    texts: readonly string[];
    expectedDim?: number;
  }): Promise<number[][]> {
    if (params.texts.length === 0) return [];
    const base = requireProviderBaseUrl(params.baseUrl, 'OLLAMA');
    const res = await llmFetch(
      this.fetchImpl,
      `${base}/api/embed`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: params.modelId, input: [...params.texts] }),
      },
      EMBED_TIMEOUT_MS,
    );
    await assertAdapterHttpResponse(res);
    const json = (await res.json()) as { embeddings?: unknown };
    const vectors = Array.isArray(json.embeddings) ? json.embeddings : [];
    const valid = vectors.every(
      (v): v is number[] => Array.isArray(v) && v.every((x) => typeof x === 'number'),
    );
    if (!valid || vectors.length !== params.texts.length) {
      throw new ElsyncError(
        'EMBED_RESPONSE_INVALID',
        `Ollama /api/embed вернул ${vectors.length} векторов на ${params.texts.length} текстов`,
        { modelId: params.modelId },
        { status: 502 },
      );
    }
    const embeddings = vectors as number[][];
    const dim = embeddings[0]?.length ?? 0;
    if (params.expectedDim !== undefined && dim !== params.expectedDim) {
      throw new ElsyncError(
        'EMBED_DIM_MISMATCH',
        `Модель ${params.modelId} даёт размерность ${dim}, коллекции нужна ${params.expectedDim}`,
        { modelId: params.modelId, dim, expectedDim: params.expectedDim },
        { status: 502 },
      );
    }
    return embeddings;
  }
}
