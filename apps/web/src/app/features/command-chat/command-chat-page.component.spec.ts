import { reflectComponentType } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  AiProvider,
  ChatMessage,
  ChatThread,
  CliAgentView,
  CreateChatThreadRequest,
  PostChatMessageResponse,
} from '@elsync/shared';
import { ShellStoreService } from '../../core/shell-store.service';
import { DialogsService } from '../../dialogs/dialogs.service';
import { WORKFLOW_ID } from '../../testing/fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { CommandChatPageComponent } from './command-chat-page.component';

const PROVIDER_ID = '01937a5e-00aa-7000-8000-0000000000aa';
const THREAD_PROJECT = '01937a5e-00bb-7000-8000-0000000000b1';
const THREAD_WORKFLOW = '01937a5e-00bb-7000-8000-0000000000b2';
const NEW_THREAD = '01937a5e-00bb-7000-8000-0000000000b3';
const TS = '2026-12-01T09:00:00.000Z';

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

const thread = (id: string, title: string, routineId?: string): ChatThread => ({
  id,
  tenantId: 'owner',
  title,
  mode: 'CHAT_ONLY',
  target: { type: 'provider', providerId: PROVIDER_ID, modelId: 'sonnet' },
  ...(routineId && { routineId }),
  createdAt: TS,
  updatedAt: TS,
});

const message = (id: string, threadId: string, role: 'user' | 'assistant', content: string) =>
  ({
    id,
    tenantId: 'owner',
    threadId,
    role,
    content,
    status: 'COMPLETED',
    ...(role === 'assistant' && { modelUsed: 'sonnet' }),
    createdAt: TS,
  }) as ChatMessage;

describe('CommandChatPageComponent (V3-09)', () => {
  let createBodies: CreateChatThreadRequest[];
  /** «БД» сервера: сообщения тредов (DB-First — лента перечитывается при смене треда). */
  let stored: ChatMessage[];

  async function render(threads: ChatThread[]) {
    createBodies = [];
    stored = [];
    await TestBed.configureTestingModule({
      imports: [CommandChatPageComponent],
      providers: [
        ...provideWebTest({
          api: {
            listChatThreads: () => Promise.resolve(threads),
            listProviders: () => Promise.resolve([provider]),
            listProviderModels: () => Promise.resolve([{ id: 'sonnet' }]),
            listCliAgents: () => Promise.resolve([cliAgent]),
            listChatMessages: ((threadId: string) =>
              Promise.resolve(stored.filter((m) => m.threadId === threadId))) as never,
            getWorkflow: () => Promise.reject(new Error('offline')),
            createChatThread: ((body: CreateChatThreadRequest) => {
              createBodies.push(body);
              return Promise.resolve({ ...thread(NEW_THREAD, 'Новый'), ...body });
            }) as never,
            postChatMessage: ((threadId: string, body: { text: string }) => {
              const res: PostChatMessageResponse = {
                message: message(
                  '01937a5e-0f00-7000-8000-000000000001',
                  threadId,
                  'user',
                  body.text,
                ),
                reply: message(
                  '01937a5e-0f00-7000-8000-000000000002',
                  threadId,
                  'assistant',
                  'Сейчас ничего не выполняется.',
                ),
              };
              stored.push(res.message, ...(res.reply ? [res.reply] : []));
              return Promise.resolve(res);
            }) as never,
          },
        }),
        {
          provide: DialogsService,
          useValue: { openCreateWorkflow: vi.fn(), openAddNode: vi.fn() },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CommandChatPageComponent);
    const root = fixture.nativeElement as HTMLElement;
    const store = TestBed.inject(ShellStoreService);
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelectorAll('[data-testid="chat-target-select"] option')).toHaveLength(2);
    });
    return { fixture, root, store };
  }

  const switcherTitles = (root: HTMLElement) =>
    [...root.querySelectorAll('[data-testid="thread-switcher"] option')]
      .slice(1)
      .map((o) => o.textContent?.trim());

  it('OnPush + Signals; пустой пульт — приветствие с подсказками, контекст «Проект»', async () => {
    expect(reflectComponentType(CommandChatPageComponent)?.selector).toBe('els-command-chat-page');
    // ComponentDef.onPush — скомпилированная стратегия ChangeDetectionStrategy.OnPush.
    const def = (CommandChatPageComponent as unknown as { ɵcmp: { onPush: boolean } }).ɵcmp;
    expect(def.onPush).toBe(true);

    const { root } = await render([]);
    expect(root.querySelector('[data-testid="console-welcome"]')).not.toBeNull();
    expect(root.querySelectorAll('[data-testid="console-hint"]')).toHaveLength(4);
    expect(root.querySelector('[data-testid="console-context-chip"]')?.textContent).toContain(
      'Проект',
    );
    expect(root.querySelector('[data-testid="composer-attach"]')).not.toBeNull();
  });

  it('отправка: тред создаётся строгим V2-телом без scopeType, ответ с modelUsed в ленте', async () => {
    const { fixture, root } = await render([]);
    const composer = root.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"]');
    if (!composer) throw new Error('нет композера');
    composer.value = 'Что сейчас выполняется?';
    composer.dispatchEvent(new Event('input'));
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="chat-feed"]')?.textContent).toContain(
        'Сейчас ничего не выполняется.',
      );
    });
    expect(createBodies).toHaveLength(1);
    expect(Object.keys(createBodies[0] ?? {}).sort()).toEqual(['mode', 'target']);
    expect(root.querySelector('[data-testid="msg-model-used"]')?.textContent).toContain('sonnet');
    expect(fixture.componentInstance.activeThread()?.id).toBe(NEW_THREAD);
    expect(switcherTitles(root)).toEqual(['Новый']);
  });

  it('Shift+Enter не отправляет сообщение', async () => {
    const { fixture, root } = await render([]);
    const composer = root.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"]');
    if (!composer) throw new Error('нет композера');
    composer.value = 'строка';
    composer.dispatchEvent(new Event('input'));
    composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    await fixture.whenStable();
    expect(createBodies).toHaveLength(0);
  });

  it('контекст WORKFLOW: треды фильтруются, новый тред уходит с routineId', async () => {
    const { fixture, root, store } = await render([
      thread(THREAD_PROJECT, 'Общий вопрос'),
      thread(THREAD_WORKFLOW, 'Про Ч/б фото', WORKFLOW_ID),
    ]);
    expect(switcherTitles(root)).toEqual(['Общий вопрос', 'Про Ч/б фото']);
    expect(fixture.componentInstance.activeThread()?.id).toBe(THREAD_PROJECT);

    await store.setConsoleContext({ scopeType: 'WORKFLOW', workflowId: WORKFLOW_ID });
    await fixture.whenStable();
    expect(switcherTitles(root)).toEqual(['Про Ч/б фото']);
    expect(fixture.componentInstance.activeThread()?.id).toBe(THREAD_WORKFLOW);
    expect(root.querySelector('[data-testid="console-context-chip"]')?.textContent).toContain(
      'Сценарий',
    );

    root.querySelector<HTMLButtonElement>('[data-testid="new-thread"]')?.click();
    await fixture.whenStable();
    const composer = root.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer"]');
    if (!composer) throw new Error('нет композера');
    composer.value = 'Почему упал запуск?';
    composer.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    root.querySelector<HTMLButtonElement>('[data-testid="chat-send"]')?.click();
    await vi.waitFor(() => expect(createBodies).toHaveLength(1));
    expect(createBodies[0]?.routineId).toBe(WORKFLOW_ID);
    expect(createBodies[0]).not.toHaveProperty('scopeType');
  });

  it('смена модели: индикатор строки статуса и сброс FILE_WRITE для API-провайдера', async () => {
    const { fixture, root, store } = await render([]);
    expect(store.activeModelLabel()).toContain('Anthropic: sonnet');

    const select = root.querySelector<HTMLSelectElement>('[data-testid="chat-target-select"]');
    if (!select) throw new Error('нет выбора модели');
    select.value = select.options[1]?.value ?? '';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(store.activeModelLabel()).toContain('claude_cli');

    root.querySelector<HTMLButtonElement>('[data-testid="chat-mode-file-write"]')?.click();
    await fixture.whenStable();
    select.value = select.options[0]?.value ?? '';
    select.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(root.querySelector('[data-mode="CHAT_ONLY"]')?.getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(store.activeModelLabel()).toContain('Anthropic: sonnet');
  });
});
