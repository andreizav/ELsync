import type { AiProvider } from '@elsync/shared';
import { describe, expect, it, vi } from 'vitest';
import { ElsyncError } from '../common/elsync-error.js';
import { Prisma } from '../generated/prisma/client.js';
import type { LlmGatewayService } from '../usage/llm-gateway.service.js';
import { LmStudioProviderService } from './lm-studio-provider.service.js';
import { ProviderConnectivityService } from './provider-connectivity.service.js';
import { parseProviderConfig, type ProvidersService } from './providers.service.js';

function provider(overrides: Partial<AiProvider>): AiProvider {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'LM_STUDIO',
    name: 'Local',
    baseUrl: 'http://localhost:1234',
    enabled: true,
    apiKey: null,
    lastCheckAt: null,
    lastCheckOk: null,
    config: null,
    ...overrides,
  };
}

function makeService(opts: {
  providers?: AiProvider[];
  listModels?: (
    tenantId: string,
    id: string,
  ) => Promise<Array<{ id: string; displayName?: string }>>;
  fetchImpl?: typeof fetch;
}): ProviderConnectivityService {
  const providers = {
    list: vi.fn(async () => opts.providers ?? []),
  } as unknown as ProvidersService;
  const gateway = {
    listProviderModels: vi.fn(opts.listModels ?? (async () => [])),
  } as unknown as LlmGatewayService;
  return new ProviderConnectivityService(
    providers,
    gateway,
    new LmStudioProviderService(opts.fetchImpl ?? null),
    opts.fetchImpl ?? null,
  );
}

describe('ProviderConnectivityService', () => {
  it('listAvailableModels: только включённые провайдеры, бейдж локальных, недоступный пропущен', async () => {
    const lm = provider({ id: '00000000-0000-4000-8000-00000000000a', name: 'LM' });
    const down = provider({ id: '00000000-0000-4000-8000-00000000000b', type: 'OLLAMA' });
    const off = provider({ id: '00000000-0000-4000-8000-00000000000c', enabled: false });
    const service = makeService({
      providers: [lm, down, off],
      listModels: async (_t, id) => {
        if (id === down.id) throw new Error('ECONNREFUSED');
        return [{ id: 'qwen2.5-7b' }];
      },
    });

    const options = await service.listAvailableModels('t1');

    expect(options).toEqual([
      expect.objectContaining({
        key: `${lm.id}::qwen2.5-7b`,
        label: '[LM Studio] LM: qwen2.5-7b',
        isLocal: true,
        badge: 'LM Studio',
      }),
    ]);
  });

  it('testUnsaved: облачные провайдеры не проверяются без сохранения', async () => {
    const fetchImpl = vi.fn();
    const service = makeService({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const res = await service.testUnsaved({ type: 'ANTHROPIC' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('ANTHROPIC');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('testUnsaved: Ollama — список моделей из /api/tags', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ models: [{ name: 'llama3' }, {}] }),
    }));
    const service = makeService({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const res = await service.testUnsaved({ type: 'OLLAMA', baseUrl: 'http://127.0.0.1:11434/' });
    expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:11434/api/tags', expect.anything());
    expect(res).toMatchObject({ ok: true, models: [{ id: 'llama3' }] });
  });
});

describe('ProviderConnectivityService.discoverLocal', () => {
  it('находит LM Studio, помечает уже подключённую Ollama и не падает на недоступном', async () => {
    const ollama = provider({ id: '00000000-0000-4000-8000-00000000000d', type: 'OLLAMA' });
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.startsWith('http://127.0.0.1:1234')) {
        return { ok: true, json: async () => ({ data: [{ id: 'hermes-4-70b-mlx' }] }) };
      }
      throw new Error('ECONNREFUSED');
    });
    const service = makeService({
      providers: [ollama],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const found = await service.discoverLocal('t1');

    expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:1234/v1/models', expect.anything());
    expect(found).toEqual([
      expect.objectContaining({
        type: 'LM_STUDIO',
        baseUrl: 'http://127.0.0.1:1234',
        reachable: true,
        configuredProviderId: null,
        models: [expect.objectContaining({ id: 'hermes-4-70b-mlx' })],
      }),
      expect.objectContaining({
        type: 'OLLAMA',
        reachable: false,
        configuredProviderId: ollama.id,
      }),
    ]);
  });
});

describe('parseProviderConfig', () => {
  it('undefined — без изменений, null — очистка', () => {
    expect(parseProviderConfig('LM_STUDIO', undefined)).toBeUndefined();
    expect(parseProviderConfig('LM_STUDIO', null)).toBe(Prisma.DbNull);
  });

  it('LM_STUDIO: валидный config проходит, лишние поля и неверные значения — 400', () => {
    expect(parseProviderConfig('LM_STUDIO', { temperature: 0.2 })).toMatchObject({
      temperature: 0.2,
    });
    expect(() => parseProviderConfig('LM_STUDIO', { temperature: 5 })).toThrow(ElsyncError);
    expect(() => parseProviderConfig('LM_STUDIO', { unknown: true })).toThrow(ElsyncError);
  });

  it('config для других типов запрещён', () => {
    expect(() => parseProviderConfig('ANTHROPIC', { temperature: 0.2 })).toThrow(
      /не поддерживает config/,
    );
  });
});
