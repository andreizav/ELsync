import { TestBed } from '@angular/core/testing';
import type { CreateAiProviderRequest, LocalProviderDiscovery } from '@elsync/shared';
import { provideWebTest } from '../../testing/test-providers';
import { LocalProvidersBannerComponent } from './local-providers-banner.component';

const lmStudio: LocalProviderDiscovery = {
  type: 'LM_STUDIO',
  baseUrl: 'http://127.0.0.1:1234',
  reachable: true,
  models: [{ id: 'qwen2.5-coder-32b-instruct-mlx' }, { id: 'hermes-4-70b-mlx' }],
  configuredProviderId: null,
};
const ollamaDown: LocalProviderDiscovery = {
  type: 'OLLAMA',
  baseUrl: 'http://127.0.0.1:11434',
  reachable: false,
  models: [],
  configuredProviderId: null,
};

describe('LocalProvidersBannerComponent', () => {
  async function render(discovered: LocalProviderDiscovery[][]) {
    const created: CreateAiProviderRequest[] = [];
    let call = 0;
    await TestBed.configureTestingModule({
      imports: [LocalProvidersBannerComponent],
      providers: provideWebTest({
        api: {
          discoverLocalProviders: () =>
            Promise.resolve(discovered[Math.min(call++, discovered.length - 1)] ?? []),
          createProvider: (body: CreateAiProviderRequest) => {
            created.push(body);
            return Promise.resolve(null);
          },
        },
      }),
    }).compileComponents();
    const fixture = TestBed.createComponent(LocalProvidersBannerComponent);
    await fixture.whenStable();
    return { fixture, root: fixture.nativeElement as HTMLElement, created };
  }

  it('показывает только доступный и не подключённый сервер и подключает его в 1 клик', async () => {
    const connected = { ...lmStudio, configuredProviderId: '01937a5e-00aa-7000-8000-0000000000aa' };
    const { fixture, root, created } = await render([
      [lmStudio, ollamaDown],
      [connected, ollamaDown],
    ]);
    const emitted = vi.fn();
    fixture.componentInstance.connected.subscribe(emitted);

    const cards = root.querySelectorAll('[data-testid="local-provider-found"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]?.getAttribute('data-type')).toBe('LM_STUDIO');

    root.querySelector<HTMLButtonElement>('[data-testid="local-provider-connect"]')?.click();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(emitted).toHaveBeenCalledWith('LM_STUDIO');
    });
    expect(created).toEqual([
      { type: 'LM_STUDIO', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234', enabled: true },
    ]);
    expect(root.querySelectorAll('[data-testid="local-provider-found"]')).toHaveLength(0);
  });

  it('ничего не рендерит, если обнаружение недоступно', async () => {
    const { root } = await render([]);
    expect(root.querySelector('[data-testid="local-provider-found"]')).toBeNull();
  });
});
