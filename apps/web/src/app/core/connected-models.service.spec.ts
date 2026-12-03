import { TestBed } from '@angular/core/testing';
import type { AiProvider, CliAgentView } from '@elsync/shared';
import { provideWebTest } from '../testing/test-providers';
import { ConnectedModelsService } from './connected-models.service';

const LIVE = '01937a5e-00aa-7000-8000-0000000000aa';
const DOWN = '01937a5e-00ab-7000-8000-0000000000ab';
const OFF = '01937a5e-00ac-7000-8000-0000000000ac';

const provider = (id: string, name: string, enabled = true): AiProvider =>
  ({
    id,
    type: 'LM_STUDIO',
    name,
    baseUrl: 'http://127.0.0.1:1234',
    enabled,
    apiKey: null,
    lastCheckAt: null,
    lastCheckOk: null,
  }) as AiProvider;

const cli = (lastCheckOk: boolean | null): CliAgentView =>
  ({
    id: '01937a5e-00cc-7000-8000-0000000000cc',
    tenantId: 'owner',
    type: 'CLAUDE_CLI',
    binPath: '/usr/local/bin/claude',
    version: null,
    isDefault: true,
    authMode: 'subscription_login',
    secretId: null,
    localProviderId: null,
    localModelId: null,
    lastCheckAt: null,
    lastCheckOk,
    lastCheckOutput: null,
  }) as CliAgentView;

describe('ConnectedModelsService (V3-11a)', () => {
  function setup(agents: CliAgentView[]) {
    const listProviderModels = vi.fn((id: string) =>
      id === DOWN
        ? Promise.reject(new Error('ECONNREFUSED'))
        : Promise.resolve([
            { id: 'qwen2.5-coder-32b-instruct-mlx' },
            { id: 'text-embedding-nomic-embed-text-v1.5' },
          ]),
    );
    TestBed.configureTestingModule({
      providers: provideWebTest({
        api: {
          listProviders: () =>
            Promise.resolve([
              provider(LIVE, 'LM Studio'),
              provider(DOWN, 'Down'),
              provider(OFF, 'Off', false),
            ]),
          listProviderModels,
          listCliAgents: () => Promise.resolve(agents),
        },
      }),
    });
    return { service: TestBed.inject(ConnectedModelsService), listProviderModels };
  }

  it('только реально отвечающие провайдеры и чат-модели, без эмбеддингов и выключенных', async () => {
    const { service, listProviderModels } = setup([cli(true)]);
    await service.refresh();
    expect(service.options().map((o) => o.label)).toEqual([
      '[LM Studio] LM Studio: qwen2.5-coder-32b-instruct-mlx',
      expect.stringContaining('claude_cli'),
    ]);
    expect(listProviderModels).not.toHaveBeenCalledWith(OFF);
    expect(service.count()).toBe(2);
  });

  it('CLI-агент с проваленной проверкой не предлагается; повторные вызовы — один запрос', async () => {
    const { service, listProviderModels } = setup([cli(false)]);
    await Promise.all([service.refresh(), service.refresh()]);
    expect(service.options().every((o) => o.target.type === 'provider')).toBe(true);
    expect(listProviderModels).toHaveBeenCalledTimes(2);
  });
});
