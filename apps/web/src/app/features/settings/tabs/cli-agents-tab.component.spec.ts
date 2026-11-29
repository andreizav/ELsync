import { TestBed } from '@angular/core/testing';
import type { AiProvider, CliAgentView, PatchCliAgentRequest } from '@elsync/shared';
import { provideWebTest } from '../../../testing/test-providers';
import { CliAgentsTabComponent } from './cli-agents-tab.component';

const LM_ID = '01937a5e-00aa-7000-8000-0000000000aa';
const ANTHROPIC_ID = '01937a5e-00ab-7000-8000-0000000000ab';

const providers = [
  { id: LM_ID, type: 'LM_STUDIO', name: 'LM Studio', enabled: true },
  { id: ANTHROPIC_ID, type: 'ANTHROPIC', name: 'Anthropic', enabled: true },
] as AiProvider[];

const agent = {
  id: '01937a5e-00cc-7000-8000-0000000000cc',
  tenantId: 'local',
  type: 'CLAUDE_CLI',
  binPath: '/usr/local/bin/claude',
  version: '2.1.330',
  isDefault: true,
  authMode: 'subscription_login',
  secretId: null,
  localProviderId: null,
  localModelId: null,
  lastCheckAt: null,
  lastCheckOk: null,
  lastCheckOutput: null,
} as CliAgentView;

describe('CliAgentsTabComponent — локальная модель для Claude CLI', () => {
  async function render() {
    const patches: PatchCliAgentRequest[] = [];
    let current = agent;
    await TestBed.configureTestingModule({
      imports: [CliAgentsTabComponent],
      providers: provideWebTest({
        api: {
          listCliAgents: () => Promise.resolve([current]),
          listProviders: () => Promise.resolve(providers),
          listProviderModels: (id: string) =>
            Promise.resolve(
              id === LM_ID
                ? [{ id: 'qwen2.5-coder-32b-instruct-mlx' }, { id: 'hermes-4-70b-mlx' }]
                : [{ id: 'claude-sonnet-5-5' }],
            ),
          updateCliAgent: (_id: string, body: PatchCliAgentRequest) => {
            patches.push(body);
            current = { ...current, ...body } as CliAgentView;
            return Promise.resolve(current);
          },
        },
      }),
    }).compileComponents();
    const fixture = TestBed.createComponent(CliAgentsTabComponent);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(fixture.componentInstance.localModels()).toHaveLength(2);
    });
    return { fixture, root, patches };
  }

  it('режим «Локальная модель» сразу закрепляет первую модель LM Studio, затем её можно сменить', async () => {
    const { fixture, root, patches } = await render();
    const auth = root.querySelector<HTMLSelectElement>('select');
    if (!auth) throw new Error('нет выбора аутентификации');
    expect(Array.from(auth.options).map((o) => o.value)).toContain('local_provider');

    auth.value = 'local_provider';
    auth.dispatchEvent(new Event('change'));
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="cli-local-model"]')).not.toBeNull();
    });
    expect(patches[0]).toEqual({
      authMode: 'local_provider',
      localProviderId: LM_ID,
      localModelId: 'qwen2.5-coder-32b-instruct-mlx',
    });

    const model = root.querySelector<HTMLSelectElement>('[data-testid="cli-local-model"]');
    if (!model) throw new Error('нет выбора локальной модели');
    // Модели Anthropic в список оркестратора не попадают.
    expect(model.options).toHaveLength(2);
    model.value = model.options[1]?.value ?? '';
    model.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]?.localModelId).toBe('hermes-4-70b-mlx');
  });
});
