import { describe, expect, it } from 'vitest';
import type { HttpFetchLike } from '../llm-http.js';
import { AnthropicAdapter } from './anthropic.adapter.js';
import { FallbackableLlmError } from './llm-adapter.js';
import { OllamaAdapter } from './ollama.adapter.js';
import { OpenAiCompatAdapter } from './openai-compat.adapter.js';

/** Поток из кусков, разрезанных в произвольных местах (как реальная сеть). */
function chunkedResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

function streamFetch(chunks: readonly string[]): {
  fetchImpl: HttpFetchLike;
  bodies: Array<Record<string, unknown>>;
} {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchImpl: HttpFetchLike = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return chunkedResponse(chunks);
  };
  return { fetchImpl, bodies };
}

const PARAMS = {
  baseUrl: 'http://llm.lan',
  apiKey: 'k',
  modelId: 'm',
  messages: [{ role: 'user' as const, content: 'Привет' }],
};

describe('Потоковые адаптеры LLM (V3-18)', () => {
  it('OpenAI-compat: SSE-дельты (чанки режут строки), usage последним чанком', async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"При"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"вет"}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":2}}\n\n' +
      'data: [DONE]\n\n';
    const { fetchImpl, bodies } = streamFetch([sse.slice(0, 20), sse.slice(20, 61), sse.slice(61)]);
    const deltas: string[] = [];
    const res = await new OpenAiCompatAdapter(fetchImpl).completeStream(PARAMS, (d) =>
      deltas.push(d),
    );
    expect(deltas).toEqual(['При', 'вет']);
    expect(res.text).toBe('Привет');
    expect(res.usage).toMatchObject({ inputTokens: 11, outputTokens: 2 });
    expect(bodies[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('OpenAI-compat: refusal в потоке → FallbackableLlmError', async () => {
    const { fetchImpl } = streamFetch(['data: {"choices":[{"delta":{"refusal":"нет"}}]}\n\n']);
    await expect(
      new OpenAiCompatAdapter(fetchImpl).completeStream(PARAMS, () => {}),
    ).rejects.toBeInstanceOf(FallbackableLlmError);
  });

  it('Ollama: NDJSON, токены из финального чанка done', async () => {
    const lines =
      '{"message":{"content":"Да"},"done":false}\n' +
      '{"message":{"content":"!"},"done":false}\n' +
      '{"message":{"content":""},"done":true,"prompt_eval_count":40,"eval_count":2}\n';
    const { fetchImpl, bodies } = streamFetch([lines.slice(0, 30), lines.slice(30)]);
    const deltas: string[] = [];
    const res = await new OllamaAdapter(fetchImpl).completeStream(PARAMS, (d) => deltas.push(d));
    expect(deltas.join('')).toBe('Да!');
    expect(res.usage).toMatchObject({ inputTokens: 40, outputTokens: 2 });
    expect(bodies[0]).toMatchObject({ stream: true });
  });

  it('Anthropic: message_start/content_block_delta/message_delta, кэш и system cache_control', async () => {
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5,"cache_read_input_tokens":900,"output_tokens":1}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Ок"}}\n\n',
      'event: ping\ndata: {"type":"ping"}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n',
    ].join('');
    const { fetchImpl, bodies } = streamFetch([sse]);
    const deltas: string[] = [];
    const res = await new AnthropicAdapter(fetchImpl).completeStream(
      { ...PARAMS, messages: [{ role: 'system', content: 'Контракт' }, ...PARAMS.messages] },
      (d) => deltas.push(d),
    );
    expect(deltas).toEqual(['Ок']);
    expect(res.usage).toEqual({
      inputTokens: 5,
      outputTokens: 7,
      cacheReadTokens: 900,
      cacheWriteTokens: 0,
    });
    expect(bodies[0]).toMatchObject({
      stream: true,
      system: [{ type: 'text', text: 'Контракт', cache_control: { type: 'ephemeral' } }],
    });
  });

  it('Anthropic: событие overloaded_error → кандидат для fallback', async () => {
    const { fetchImpl } = streamFetch([
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}\n\n',
    ]);
    await expect(
      new AnthropicAdapter(fetchImpl).completeStream(PARAMS, () => {}),
    ).rejects.toMatchObject({ code: 'LLM_UPSTREAM_5XX' });
  });
});
