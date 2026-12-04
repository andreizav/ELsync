import { TestBed } from '@angular/core/testing';
import type { CliAgentView, PatchCliAgentRequest } from '@elsync/shared';
import { provideWebTest } from '../../../testing/test-providers';
import { CliChatAccessComponent } from './cli-chat-access.component';

const agent = {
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
  lastCheckOk: null,
  lastCheckOutput: null,
} as CliAgentView;

describe('Права моделей CLI в чате (WORK / только чтение)', () => {
  it('без настройки — WORK у всех; переключение модели сохраняет отдельное правило', async () => {
    const patches: PatchCliAgentRequest[] = [];
    await TestBed.configureTestingModule({
      imports: [CliChatAccessComponent],
      providers: [
        ...provideWebTest({
          api: {
            listCliAgentModels: () =>
              Promise.resolve([{ id: 'claude-opus-5-5' }, { id: 'claude-haiku-5-5' }]),
            updateCliAgent: (_id: string, patch: PatchCliAgentRequest) => {
              patches.push(patch);
              return Promise.resolve({ ...agent, ...patch });
            },
          },
        }),
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CliChatAccessComponent);
    fixture.componentRef.setInput('agent', agent);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      // Модель CLI по умолчанию + две модели.
      expect(root.querySelectorAll('[data-testid="cli-access-row"]')).toHaveLength(3);
    });
    const haiku = root.querySelector('[data-model="claude-haiku-5-5"]');
    expect(
      haiku?.querySelector('[data-testid="cli-access-work"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    haiku?.querySelector<HTMLButtonElement>('[data-testid="cli-access-read"]')?.click();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(patches.at(-1)).toEqual({
        chatAccess: { default: 'work', models: { 'claude-haiku-5-5': 'read' } },
      });
    });
    expect(
      haiku?.querySelector('[data-testid="cli-access-read"]')?.getAttribute('aria-pressed'),
    ).toBe('true');

    // Общее правило меняется, отдельные правила моделей сохраняются.
    root.querySelector<HTMLButtonElement>('[data-testid="cli-access-default-read"]')?.click();
    await vi.waitFor(() =>
      expect(patches.at(-1)).toEqual({
        chatAccess: { default: 'read', models: { 'claude-haiku-5-5': 'read' } },
      }),
    );
  });
});
