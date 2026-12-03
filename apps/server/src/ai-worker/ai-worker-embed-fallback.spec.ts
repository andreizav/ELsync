import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiWorkerService, type FetchLike } from './ai-worker.service.js';

const DIM = 768;

function vec(seed: number): number[] {
  return Array.from({ length: DIM }, (_, i) => ((seed + i) % 7) / 7);
}

describe('AiWorkerService.embed — запасной Ollama /api/embed (V3-17)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function setup(worker: 'down' | 'error500' | 'bad400'): {
    service: AiWorkerService;
    urls: string[];
    ollamaBodies: unknown[];
  } {
    const urls: string[] = [];
    const ollamaBodies: unknown[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      urls.push(url);
      if (url.endsWith('/api/embed')) {
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        ollamaBodies.push(body);
        return Response.json({ embeddings: body.input.map((_, i) => vec(i)) });
      }
      if (worker === 'down') throw new TypeError('fetch failed');
      return new Response('upstream', { status: worker === 'error500' ? 500 : 400 });
    };
    return { service: new AiWorkerService(fetchImpl), urls, ollamaBodies };
  }

  it('ai-worker недоступен + fallback настроен → Ollama с E5-префиксами', async () => {
    vi.stubEnv('AI_WORKER_URL', 'http://127.0.0.1:18001');
    vi.stubEnv('ELSYNC_EMBED_FALLBACK_OLLAMA_URL', 'http://127.0.0.1:11434');
    vi.stubEnv('ELSYNC_EMBED_FALLBACK_MODEL', 'e5-base');
    const { service, urls, ollamaBodies } = setup('down');

    const vectors = await service.embed(['кот', 'пёс'], 'passage');

    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toHaveLength(DIM);
    expect(urls).toEqual(['http://127.0.0.1:18001/embed', 'http://127.0.0.1:11434/api/embed']);
    expect(ollamaBodies).toEqual([{ model: 'e5-base', input: ['passage: кот', 'passage: пёс'] }]);
  });

  it('5xx ai-worker и отсутствующий AI_WORKER_URL тоже уходят в fallback', async () => {
    vi.stubEnv('ELSYNC_EMBED_FALLBACK_OLLAMA_URL', 'http://127.0.0.1:11434');
    vi.stubEnv('ELSYNC_EMBED_FALLBACK_MODEL', 'e5-base');

    vi.stubEnv('AI_WORKER_URL', 'http://127.0.0.1:18001');
    const err500 = setup('error500');
    expect(await err500.service.embed(['q'], 'query')).toHaveLength(1);
    expect(err500.ollamaBodies).toEqual([{ model: 'e5-base', input: ['query: q'] }]);

    vi.stubEnv('AI_WORKER_URL', '');
    const noUrl = setup('down');
    expect(await noUrl.service.embed(['q'], 'query')).toHaveLength(1);
    expect(noUrl.urls).toEqual(['http://127.0.0.1:11434/api/embed']);
  });

  it('без настроенного fallback — исходная ошибка; 4xx ai-worker не маскируется', async () => {
    vi.stubEnv('AI_WORKER_URL', 'http://127.0.0.1:18001');
    await expect(setup('down').service.embed(['q'], 'query')).rejects.toMatchObject({
      code: 'AI_WORKER_UNAVAILABLE',
    });

    vi.stubEnv('ELSYNC_EMBED_FALLBACK_OLLAMA_URL', 'http://127.0.0.1:11434');
    vi.stubEnv('ELSYNC_EMBED_FALLBACK_MODEL', 'e5-base');
    const bad = setup('bad400');
    await expect(bad.service.embed(['q'], 'query')).rejects.toMatchObject({
      code: 'AI_WORKER_BAD_REQUEST',
    });
    expect(bad.ollamaBodies).toEqual([]);
  });
});
