import { TestBed } from '@angular/core/testing';
import type { AiProvider, ChatMessage, ChatThread, CliAgentView } from '@elsync/shared';
import { DialogsService } from '../../dialogs/dialogs.service';
import { FOLDER_ID } from '../../testing/fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { ChatPanelComponent } from './chat-panel.component';

const PROVIDER_ID = '01937a5e-00aa-7000-8000-0000000000aa';
const THREAD_ID = '01937a5e-00bb-7000-8000-0000000000bb';
const TS = '2026-11-29T10:00:00.000Z';

const provider = {
  id: PROVIDER_ID,
  type: 'ANTHROPIC',
  name: 'Anthropic',
  baseUrl: null,
  enabled: true,
  apiKey: null,
  lastCheckAt: null,
  lastCheckOk: null,
} as AiProvider;

const cliAgent = {
  id: '01937a5e-00cc-7000-8000-0000000000cc',
  tenantId: 'local',
  type: 'CLAUDE_CLI',
  binPath: '/usr/local/bin/claude',
  version: null,
  isDefault: true,
  authMode: 'subscription_login',
  secretId: null,
  lastCheckAt: null,
  lastCheckOk: null,
  lastCheckOutput: null,
} as CliAgentView;

const thread: ChatThread = {
  id: THREAD_ID,
  tenantId: 'local',
  title: 'Архитектура',
  mode: 'CHAT_ONLY',
  target: { type: 'provider', providerId: PROVIDER_ID, modelId: 'model-from-list' },
  createdAt: TS,
  updatedAt: TS,
};

const draftReply: ChatMessage = {
  id: '01937a5e-00dd-7000-8000-0000000000dd',
  tenantId: 'local',
  threadId: THREAD_ID,
  role: 'assistant',
  content: 'Предлагаю такой промпт:',
  draftPrompt: {
    goal: 'ROUTINE',
    title: 'Ч/б копии фото',
    text: 'Возьми фото из папки Drive и сохрани ч/б копии',
    folderId: FOLDER_ID,
    executionMode: 'auto',
  },
  createdAt: TS,
};

describe('ChatPanelComponent (§14.8)', () => {
  const dialogs = { openCreateRoutine: vi.fn(), openAddElement: vi.fn() };

  async function render(withThread: boolean) {
    dialogs.openCreateRoutine.mockReset();
    dialogs.openAddElement.mockReset();
    await TestBed.configureTestingModule({
      imports: [ChatPanelComponent],
      providers: [
        ...provideWebTest({
          api: {
            listProviders: () => Promise.resolve([provider]),
            listProviderModels: () => Promise.resolve([{ id: 'model-from-list' }]),
            listCliAgents: () => Promise.resolve([cliAgent]),
            listChatMessages: () => Promise.resolve([draftReply]),
          },
        }),
        { provide: DialogsService, useValue: dialogs },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ChatPanelComponent);
    if (withThread) fixture.componentRef.setInput('thread', thread);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelectorAll('[data-testid="chat-target-select"] option')).toHaveLength(2);
    });
    return { fixture, root };
  }

  const fileWriteButton = (root: HTMLElement): HTMLButtonElement => {
    const button = root.querySelector<HTMLButtonElement>('[data-testid="chat-mode-file-write"]');
    if (!button) throw new Error('нет переключателя «Создание файлов»');
    return button;
  };

  it('«Создание файлов» недоступно для провайдера-API и доступно для CLI-агента', async () => {
    const { fixture, root } = await render(false);
    const select = root.querySelector<HTMLSelectElement>('[data-testid="chat-target-select"]');
    if (!select) throw new Error('нет выбора модели');
    expect(select.options[0]?.textContent).toContain('Anthropic: model-from-list');
    expect(fileWriteButton(root).disabled).toBe(true);

    select.value = select.options[1]?.value ?? '';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(fileWriteButton(root).disabled).toBe(false);

    fileWriteButton(root).click();
    await fixture.whenStable();
    expect(fixture.componentInstance.mode()).toBe('FILE_WRITE');

    // Обратно на провайдера — режим сбрасывается в «Общение».
    select.value = select.options[0]?.value ?? '';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(fixture.componentInstance.mode()).toBe('CHAT_ONLY');
    expect(fileWriteButton(root).disabled).toBe(true);
  });

  it('карточка draftPrompt показывает обе кнопки и передаёт промпт в мастера в 1 клик', async () => {
    const { fixture, root } = await render(true);
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="draft-prompt-card"]')).not.toBeNull();
    });
    const testRoutine = root.querySelector<HTMLButtonElement>(
      '[data-testid="draft-prompt-test-routine"]',
    );
    const createElement = root.querySelector<HTMLButtonElement>(
      '[data-testid="draft-prompt-create-element"]',
    );
    expect(testRoutine?.textContent).toContain('Протестировать в создании рутины');
    expect(createElement?.textContent).toContain('Создать элемент по промпту');

    testRoutine?.click();
    expect(dialogs.openCreateRoutine).toHaveBeenCalledWith({
      title: 'Ч/б копии фото',
      promptText: 'Возьми фото из папки Drive и сохрани ч/б копии',
      folderId: FOLDER_ID,
      executionMode: 'auto',
    });
    createElement?.click();
    expect(dialogs.openAddElement).toHaveBeenCalledWith(
      expect.objectContaining({ promptText: 'Возьми фото из папки Drive и сохрани ч/б копии' }),
    );
  });
});
