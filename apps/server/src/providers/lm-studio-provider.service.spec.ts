import { describe, expect, it, vi } from 'vitest';
import { LmStudioProviderService } from './lm-studio-provider.service.js';

describe('LmStudioProviderService', () => {
  it('нормализует baseUrl: Magnitude (:10100 → /inference/v1) и legacy (:1234 → /v1)', () => {
    const service = new LmStudioProviderService();
    expect(service.normalizeBaseUrl()).toBe('http://127.0.0.1:10100/inference/v1');
    expect(service.normalizeBaseUrl('')).toBe('http://127.0.0.1:10100/inference/v1');
    expect(service.normalizeBaseUrl('http://127.0.0.1:10100')).toBe(
      'http://127.0.0.1:10100/inference/v1',
    );
    expect(service.normalizeBaseUrl('http://127.0.0.1:10100/v1')).toBe(
      'http://127.0.0.1:10100/inference/v1',
    );
    expect(service.normalizeBaseUrl('http://host.docker.internal:10100')).toBe(
      'http://host.docker.internal:10100/inference/v1',
    );
    expect(service.normalizeBaseUrl('http://localhost:1234')).toBe('http://localhost:1234/v1');
    expect(service.normalizeBaseUrl('http://localhost:1234/')).toBe('http://localhost:1234/v1');
    expect(service.normalizeBaseUrl('http://localhost:1234/v1')).toBe('http://localhost:1234/v1');
    expect(service.normalizeBaseUrl('http://localhost:1234/v1/')).toBe('http://localhost:1234/v1');
    expect(service.normalizeBaseUrl('http://host.docker.internal:1234')).toBe(
      'http://host.docker.internal:1234/v1',
    );
    expect(service.normalizeBaseUrl('http://192.168.1.50:1234/v1/')).toBe(
      'http://192.168.1.50:1234/v1',
    );
  });

  it('testConnection: распознаёт Magnitude (name + context_length) и ошибку на выключенном порту 10100', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          {
            id: 'hf:AtomicChat/Qwen3.8-Flash-Next-GGUF/model.gguf',
            name: 'Qwen3.8 Flash Next',
            owned_by: 'huggingface',
            context_length: 262144,
          },
        ],
      }),
    });
    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    const okRes = await service.testConnection('http://127.0.0.1:10100');
    expect(fakeFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:10100/inference/v1/models',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.models).toEqual([
      {
        id: 'hf:AtomicChat/Qwen3.8-Flash-Next-GGUF/model.gguf',
        ownedBy: 'huggingface',
        displayName: 'Qwen3.8 Flash Next',
        contextWindow: 262144,
      },
    ]);

    const downFetch = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:10100'));
    const downService = new LmStudioProviderService(downFetch as unknown as typeof fetch);
    const errRes = await downService.testConnection();
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toContain('127.0.0.1:10100/inference/v1');
    expect(errRes.error).toContain('ECONNREFUSED');
  });

  it('testConnection: автоматически переключается на host.docker.internal (Docker) и на /inference/v1 (HTML SPA)', async () => {
    const dockerFetch = vi.fn(async (url: string) => {
      if (url.startsWith('http://127.0.0.1:10100')) {
        throw new Error('connect ECONNREFUSED 127.0.0.1:10100');
      }
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          data: [{ id: 'qwen3.8-flash-next', name: 'Qwen3.8 Flash Next', context_length: 262144 }],
        }),
      };
    });
    const service = new LmStudioProviderService(dockerFetch as unknown as typeof fetch);
    const res = await service.testConnection('http://127.0.0.1:10100');
    expect(res.ok).toBe(true);
    expect(res.models[0]?.displayName).toBe('Qwen3.8 Flash Next');
    expect(dockerFetch).toHaveBeenCalledWith(
      'http://host.docker.internal:10100/inference/v1/models',
      expect.anything(),
    );

    const htmlFallbackFetch = vi.fn(async (url: string) => {
      if (url === 'http://192.168.1.50:9000/v1/models') {
        return {
          ok: true,
          headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
          text: async () => '<!doctype html><title>Magnitude</title>',
        };
      }
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          data: [{ id: 'qwen3.8-flash-next', name: 'Qwen3.8 Flash Next', context_length: 262144 }],
        }),
      };
    });
    const lanService = new LmStudioProviderService(htmlFallbackFetch as unknown as typeof fetch);
    const lanRes = await lanService.testConnection('http://192.168.1.50:9000');
    expect(lanRes.ok).toBe(true);
    expect(htmlFallbackFetch).toHaveBeenCalledWith(
      'http://192.168.1.50:9000/inference/v1/models',
      expect.anything(),
    );
  });

  it('testConnection: успешно возвращает latencyMs и обнаруженные модели', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: 'qwen2.5-coder-7b', owned_by: 'lmstudio' },
          { id: 'meta-llama-3.1-8b', owned_by: 'lmstudio' },
        ],
      }),
    });

    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    const res = await service.testConnection('http://localhost:1234', 'custom-key');

    expect(res.ok).toBe(true);
    expect(res.models.length).toBe(2);
    expect(res.models[0]?.id).toBe('qwen2.5-coder-7b');
    expect(typeof res.latencyMs).toBe('number');
    expect(fakeFetch).toHaveBeenCalledWith(
      'http://localhost:1234/v1/models',
      expect.objectContaining({
        method: 'GET',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer custom-key',
        },
      }),
    );
  });

  it('testConnection: возвращает понятную ошибку при сбое соединения', async () => {
    const fakeFetch = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:1234'));
    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);

    const res = await service.testConnection('http://localhost:1234');
    expect(res.ok).toBe(false);
    expect(res.models).toEqual([]);
    expect(res.error).toContain('ECONNREFUSED');
  });

  it('listModels: возвращает список моделей провайдера', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ id: 'mistral-7b-instruct' }],
      }),
    });

    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    const models = await service.listModels('http://localhost:1234/v1');

    expect(models).toEqual([{ id: 'mistral-7b-instruct', displayName: 'mistral-7b-instruct' }]);
  });

  it('complete: выполняет chat/completions и возвращает текст и подсчитанные токены', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'Ответ от LM Studio' } }],
        usage: { prompt_tokens: 15, completion_tokens: 8 },
      }),
    });

    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    const res = await service.complete({
      baseUrl: 'http://localhost:1234',
      modelId: 'qwen2.5-coder-7b',
      messages: [{ role: 'user', content: 'Привет' }],
    });

    expect(res.text).toBe('Ответ от LM Studio');
    expect(res.usage.inputTokens).toBe(15);
    expect(res.usage.outputTokens).toBe(8);
  });

  it('complete: для Magnitude (/inference/v1) передаёт reasoning_effort=low, чтобы избежать таймаута xhigh', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'Привет' } }],
        usage: { prompt_tokens: 10, completion_tokens: 4 },
      }),
    });
    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    await service.complete({
      baseUrl: 'http://127.0.0.1:10100/inference/v1',
      modelId: 'Qwen3.8 Flash Next',
      messages: [{ role: 'user', content: 'Привет' }],
    });
    const init = fakeFetch.mock.calls[0]?.[1] as { body?: string };
    const sent = JSON.parse(init.body ?? '{}') as { reasoning_effort?: string };
    expect(sent.reasoning_effort).toBe('low');
  });

  it('complete: fallback-оценка токенов, если usage отсутствует в ответе', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '12345678' } }],
      }),
    });

    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    const res = await service.complete({
      baseUrl: 'http://localhost:1234',
      modelId: 'qwen2.5-coder-7b',
      messages: [{ role: 'user', content: '1234' }],
    });

    expect(res.text).toBe('12345678');
    expect(res.usage.inputTokens).toBe(1); // 4 / 4 = 1
    expect(res.usage.outputTokens).toBe(2); // 8 / 4 = 2
  });

  it('complete: Structured Outputs с fallback при ошибке json_schema', async () => {
    let callCount = 0;
    const fakeFetch = vi.fn().mockImplementation(async (_url, init: RequestInit) => {
      callCount++;
      const body = JSON.parse(init.body as string) as { response_format?: unknown };
      if (body.response_format) {
        // Симулируем отказ модели поддерживать response_format json_schema
        return {
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          text: async () => 'response_format not supported',
        };
      }
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"answer": 42}' } }],
          usage: { prompt_tokens: 20, completion_tokens: 10 },
        }),
      };
    });

    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    const res = await service.complete({
      baseUrl: 'http://localhost:1234',
      modelId: 'qwen2.5-coder-7b',
      messages: [{ role: 'user', content: 'Сколько?' }],
      schema: { type: 'object', properties: { answer: { type: 'number' } } },
    });

    expect(callCount).toBe(2);
    expect(res.data).toEqual({ answer: 42 });
  });

  it('complete: на 5xx fallback без response_format не выполняется', async () => {
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      text: async () => 'model loading',
    });
    const service = new LmStudioProviderService(fakeFetch as unknown as typeof fetch);
    await expect(
      service.complete({
        modelId: 'qwen2.5-coder-7b',
        messages: [{ role: 'user', content: 'x' }],
        schema: { type: 'object' },
      }),
    ).rejects.toMatchObject({ code: 'LM_STUDIO_ERROR' });
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });
});
