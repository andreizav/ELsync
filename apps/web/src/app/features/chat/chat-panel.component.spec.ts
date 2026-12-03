import { TestBed } from '@angular/core/testing';
import type { AiProvider, ChatMessage, ChatThread, CliAgentView } from '@elsync/shared';
import { RealtimeService } from '../../core/realtime.service';
import { DialogsService } from '../../dialogs/dialogs.service';
import { FOLDER_ID } from '../../testing/fixtures';
import { FakeSocket, provideWebTest } from '../../testing/test-providers';
import { ChatPanelComponent } from './chat-panel.component';

const PROVIDER_ID = '01937a5e-00aa-7000-8000-0000000000aa';
const LOCAL_PROVIDER_ID = '01937a5e-00ee-7000-8000-0000000000ee';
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

const thread: ChatThread = {
  id: THREAD_ID,
  tenantId: 'owner',
  title: 'Архитектура',
  target: { type: 'provider', providerId: PROVIDER_ID, modelId: 'model-from-list' },
  createdAt: TS,
  updatedAt: TS,
};

const draftReply: ChatMessage = {
  id: '01937a5e-00dd-7000-8000-0000000000dd',
  tenantId: 'owner',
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
  const dialogs = { openCreateWorkflow: vi.fn(), openAddNode: vi.fn() };

  async function render(
    withThread: boolean,
    setup: {
      providers: AiProvider[];
      agents: CliAgentView[];
      optionCount: number;
      createAgentInstruction?: (body: unknown) => Promise<unknown>;
    } = {
      providers: [provider],
      agents: [cliAgent],
      optionCount: 2,
    },
  ) {
    dialogs.openCreateWorkflow.mockReset();
    dialogs.openAddNode.mockReset();
    await TestBed.configureTestingModule({
      imports: [ChatPanelComponent],
      providers: [
        ...provideWebTest({
          api: {
            listProviders: () => Promise.resolve(setup.providers),
            listProviderModels: () => Promise.resolve([{ id: 'model-from-list' }]),
            listCliAgents: () => Promise.resolve(setup.agents),
            listChatMessages: () => Promise.resolve([draftReply]),
            ...(setup.createAgentInstruction && {
              createAgentInstruction: setup.createAgentInstruction,
            }),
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
      expect(fixture.componentInstance.targetOptions()).toHaveLength(setup.optionCount);
    });
    return { fixture, root };
  }

  /** Открыть меню выбора модели композера и вернуть его пункты (оверлей Material — в body). */
  async function openModelMenu(
    fixture: { whenStable: () => Promise<unknown> },
    root: HTMLElement,
  ): Promise<HTMLButtonElement[]> {
    const chip = root.querySelector<HTMLButtonElement>('[data-testid="chat-target-select"]');
    if (!chip) throw new Error('нет чипа выбора модели');
    chip.click();
    await fixture.whenStable();
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid="chat-target-option"]'),
    );
  }

  it('V3-11b: один режим — нет переключателя «Общение / Создание файлов»; модель — меню по группам', async () => {
    const update = vi.fn((_id: string, patch: unknown) =>
      Promise.resolve({ ...thread, ...(patch as object) }),
    );
    await TestBed.configureTestingModule({
      imports: [ChatPanelComponent],
      providers: [
        ...provideWebTest({
          api: {
            listProviders: () => Promise.resolve([provider]),
            listProviderModels: () => Promise.resolve([{ id: 'model-from-list' }]),
            listCliAgents: () => Promise.resolve([cliAgent]),
            listChatMessages: () => Promise.resolve([]),
            updateChatThread: update,
          },
        }),
        { provide: DialogsService, useValue: dialogs },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ChatPanelComponent);
    fixture.componentRef.setInput('thread', thread);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(fixture.componentInstance.targetOptions()).toHaveLength(2);
    });
    expect(root.querySelector('[data-mode]')).toBeNull();
    expect(root.textContent).not.toContain('Создание файлов');
    expect(root.querySelector('[data-testid="chat-target-select"]')?.textContent).toContain(
      'model-from-list',
    );

    const items = await openModelMenu(fixture, root);
    expect(items.map((i) => i.getAttribute('data-key'))).toEqual([
      `provider:${PROVIDER_ID}:model-from-list`,
      'cli:claude_cli:',
    ]);
    expect(document.body.textContent).toContain('Облачные');
    expect(document.body.textContent).toContain('CLI-агенты');
    items[1]?.click();
    await fixture.whenStable();
    // Смена модели посреди диалога — только target, без режима.
    expect(update).toHaveBeenCalledWith(THREAD_ID, {
      target: { type: 'cli', agent: 'claude_cli' },
    });
    expect(fixture.componentInstance.selectedTarget()).toEqual({
      type: 'cli',
      agent: 'claude_cli',
    });
  });

  it('Claude CLI на локальной модели: пункт «CLI → [LM Studio] модель» в группе CLI-агентов', async () => {
    const lmStudio = {
      ...provider,
      id: LOCAL_PROVIDER_ID,
      type: 'LM_STUDIO',
      name: 'LM Studio',
    } as AiProvider;
    const localAgent = {
      ...cliAgent,
      authMode: 'local_provider',
      localProviderId: LOCAL_PROVIDER_ID,
      localModelId: 'model-from-list',
    } as CliAgentView;
    const { fixture } = await render(false, {
      providers: [lmStudio],
      agents: [localAgent],
      optionCount: 3,
    });
    const options = fixture.componentInstance.targetOptions();
    expect(options.map((o) => o.group)).toEqual(['local', 'cli', 'cli']);
    expect(options[2]?.label).toContain('claude_cli → [LM Studio] model-from-list');
    const localCli = options[2];
    if (!localCli) throw new Error('нет пункта CLI на локальной модели');
    await fixture.componentInstance.onTargetSelected(localCli.target);
    expect(fixture.componentInstance.selectedTarget()).toEqual({
      type: 'cli',
      agent: 'claude_cli',
      modelId: 'model-from-list',
    });
  });

  it('карточка draftPrompt показывает обе кнопки и передаёт промпт в мастера в 1 клик', async () => {
    const { fixture, root } = await render(true);
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="draft-prompt-card"]')).not.toBeNull();
    });
    const testWorkflow = root.querySelector<HTMLButtonElement>(
      '[data-testid="draft-prompt-test-workflow"]',
    );
    const createNode = root.querySelector<HTMLButtonElement>(
      '[data-testid="draft-prompt-create-node"]',
    );
    expect(testWorkflow?.textContent).toContain('Протестировать в создании сценария');
    expect(createNode?.textContent).toContain('Создать узел по промпту');

    testWorkflow?.click();
    expect(dialogs.openCreateWorkflow).toHaveBeenCalledWith({
      title: 'Ч/б копии фото',
      promptText: 'Возьми фото из папки Drive и сохрани ч/б копии',
      folderId: FOLDER_ID,
      executionMode: 'auto',
    });
    createNode?.click();
    expect(dialogs.openAddNode).toHaveBeenCalledWith(
      expect.objectContaining({ promptText: 'Возьми фото из папки Drive и сохрани ч/б копии' }),
    );
  });

  it('V3-18: ответ QUEUED печатается потоком дельт, финальный chat.message заменяет реплику', async () => {
    const socket = new FakeSocket();
    const user: ChatMessage = {
      id: '01937a5e-00e1-7000-8000-0000000000e1',
      tenantId: 'owner',
      threadId: THREAD_ID,
      role: 'user',
      content: 'Привет',
      status: 'COMPLETED',
      createdAt: TS,
    };
    const queued: ChatMessage = {
      id: '01937a5e-00e2-7000-8000-0000000000e2',
      tenantId: 'owner',
      threadId: THREAD_ID,
      role: 'assistant',
      content: '',
      status: 'QUEUED',
      modelUsed: 'model-from-list',
      createdAt: TS,
    };
    await TestBed.configureTestingModule({
      imports: [ChatPanelComponent],
      providers: [
        ...provideWebTest({
          socket,
          api: {
            listProviders: () => Promise.resolve([provider]),
            listProviderModels: () => Promise.resolve([{ id: 'model-from-list' }]),
            listCliAgents: () => Promise.resolve([]),
            listChatMessages: () => Promise.resolve([]),
            postChatMessage: () => Promise.resolve({ message: user, reply: queued }),
          },
        }),
        { provide: DialogsService, useValue: dialogs },
      ],
    }).compileComponents();
    TestBed.inject(RealtimeService).connect();
    const fixture = TestBed.createComponent(ChatPanelComponent);
    fixture.componentRef.setInput('thread', thread);
    const root = fixture.nativeElement as HTMLElement;
    const panel = fixture.componentInstance;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(panel.selectedTarget()).not.toBeNull();
    });

    // Дельта может обогнать ответ на POST — она не теряется.
    const delta = (seq: number, text: string) =>
      socket.serverEmit('chat.stream.delta', {
        type: 'chat.stream.delta',
        ts: TS,
        tenantId: 'owner',
        data: { messageId: queued.id, seq, delta: text },
      });
    delta(0, 'Сей');
    await panel.submitMessage({ text: 'Привет', attachments: [] });
    delta(1, 'час ');
    delta(1, 'дубль ');
    delta(2, 'отвечу.');
    // Конверты разбираются асинхронно (`handleIncoming`).
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="chat-streaming"]')?.textContent).toContain(
        'Сейчас отвечу.',
      );
    });
    const streaming = root.querySelector('[data-testid="chat-streaming"]');
    expect(streaming?.textContent).not.toContain('дубль');
    expect(panel.replying()).toBe(true);
    panel.draftText.set('ещё');
    await fixture.whenStable();
    expect(root.querySelector<HTMLButtonElement>('[data-testid="chat-send"]')?.disabled).toBe(true);

    socket.serverEmit('chat.message', {
      type: 'chat.message',
      ts: TS,
      tenantId: 'owner',
      data: { ...queued, status: 'COMPLETED', content: 'Сейчас отвечу.', outputTokens: 4 },
    });
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="chat-streaming"]')).toBeNull();
    });
    const bubbles = root.querySelectorAll('[data-testid="chat-message"]');
    expect(bubbles).toHaveLength(2);
    expect(bubbles[1]?.getAttribute('data-status')).toBe('COMPLETED');
    expect(bubbles[1]?.textContent).toContain('Сейчас отвечу.');
    expect(bubbles[1]?.querySelector('[data-testid="msg-model-used"]')?.textContent).toContain(
      'model-from-list',
    );
    expect(panel.replying()).toBe(false);
    expect(panel.streams()).toEqual({});
  });

  it('V3-18: FAILED-реплика показывается как ошибка ответа', async () => {
    const socket = new FakeSocket();
    const failed: ChatMessage = {
      id: '01937a5e-00e3-7000-8000-0000000000e3',
      tenantId: 'owner',
      threadId: THREAD_ID,
      role: 'assistant',
      content: 'Бюджет токенов исчерпан (TOKEN_BUDGET_EXCEEDED)',
      status: 'FAILED',
      createdAt: TS,
    };
    await TestBed.configureTestingModule({
      imports: [ChatPanelComponent],
      providers: [
        ...provideWebTest({
          socket,
          api: {
            listProviders: () => Promise.resolve([provider]),
            listProviderModels: () => Promise.resolve([{ id: 'model-from-list' }]),
            listChatMessages: () => Promise.resolve([failed]),
          },
        }),
        { provide: DialogsService, useValue: dialogs },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ChatPanelComponent);
    fixture.componentRef.setInput('thread', thread);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-status="FAILED"]')).not.toBeNull();
    });
    const bubble = root.querySelector('[data-status="FAILED"]');
    expect(bubble?.querySelector('[role="alert"]')?.textContent).toContain('Ответ не получен');
    expect(bubble?.textContent).toContain('TOKEN_BUDGET_EXCEEDED');
  });

  it('V3-11c: «Отдать CLI-оркестратору» уходит тому, кто выбран в списке моделей', async () => {
    const lmStudio = {
      ...provider,
      id: LOCAL_PROVIDER_ID,
      type: 'LM_STUDIO',
      name: 'LM Studio',
      baseUrl: 'http://127.0.0.1:1234',
    } as AiProvider;
    const openAiCompat = {
      ...provider,
      id: '01937a5e-00ff-7000-8000-0000000000ff',
      type: 'OPENAI_COMPAT',
      name: 'Совместимый',
      baseUrl: 'http://127.0.0.1:9000',
    } as AiProvider;
    const geminiCli = {
      ...cliAgent,
      id: '01937a5e-00cd-7000-8000-0000000000cd',
      type: 'GEMINI_CLI',
      binPath: '/usr/local/bin/gemini',
      isDefault: false,
    } as CliAgentView;
    const sent: Array<Record<string, unknown>> = [];
    const { fixture, root } = await render(true, {
      providers: [provider, lmStudio, openAiCompat],
      agents: [cliAgent, geminiCli],
      optionCount: 5,
      createAgentInstruction: (body) => {
        sent.push(body as Record<string, unknown>);
        return Promise.resolve({});
      },
    });
    const panel = fixture.componentInstance;
    const button = (): HTMLButtonElement | null =>
      root.querySelector<HTMLButtonElement>('[data-testid="draft-send-to-orchestrator"]');

    // Gemini CLI выбран → инструкция уходит Gemini CLI, на кнопке видно адресата.
    panel.selectedTarget.set({ type: 'cli', agent: 'gemini_cli' });
    fixture.detectChanges();
    expect(button()?.getAttribute('data-orchestrator')).toBe('Gemini CLI');
    expect(button()?.textContent).toContain('Gemini CLI');
    await panel.handOffToOrchestrator('Сделай узел', draftReply.id);
    expect(sent.at(-1)).toMatchObject({ targetOrchestrator: 'gemini_cli', scopeType: 'PROJECT' });
    expect(sent.at(-1)).not.toHaveProperty('localProviderId');

    // Модель Anthropic → Claude CLI с этой моделью.
    panel.selectedTarget.set({
      type: 'provider',
      providerId: PROVIDER_ID,
      modelId: 'model-from-list',
    });
    await panel.handOffToOrchestrator('Сделай узел', draftReply.id);
    expect(sent.at(-1)).toMatchObject({
      targetOrchestrator: 'claude_cli',
      modelId: 'model-from-list',
    });

    // Локальная модель LM Studio → Claude CLI на этой модели (не молча claude_cli по умолчанию).
    panel.selectedTarget.set({
      type: 'provider',
      providerId: LOCAL_PROVIDER_ID,
      modelId: 'model-from-list',
    });
    fixture.detectChanges();
    expect(button()?.getAttribute('data-orchestrator')).toBe('Claude CLI · model-from-list');
    await panel.handOffToOrchestrator('Сделай узел', draftReply.id);
    expect(sent.at(-1)).toMatchObject({
      targetOrchestrator: 'claude_cli',
      modelId: 'model-from-list',
      localProviderId: LOCAL_PROVIDER_ID,
    });

    // OpenAI-совместимый API CLI-оркестратор не запускает: кнопка выключена, запроса нет.
    panel.selectedTarget.set({
      type: 'provider',
      providerId: openAiCompat.id,
      modelId: 'model-from-list',
    });
    fixture.detectChanges();
    expect(button()?.disabled).toBe(true);
    expect(button()?.getAttribute('data-orchestrator')).toBeNull();
    const before = sent.length;
    await panel.handOffToOrchestrator('Сделай узел', draftReply.id);
    expect(sent).toHaveLength(before);
  });
});
