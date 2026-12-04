import { TestBed } from '@angular/core/testing';
import type {
  ChatThread,
  ChatWorkSession,
  CliAgentView,
  UpdateChatThreadRequest,
} from '@elsync/shared';
import { RealtimeService } from '../../core/realtime.service';
import { DialogsService } from '../../dialogs/dialogs.service';
import { FakeSocket, provideWebTest } from '../../testing/test-providers';
import { ChatPanelComponent } from './chat-panel.component';

const THREAD_ID = '01937a5e-00bb-7000-8000-0000000000bb';
const JOB_ID = '01937a5e-00ab-7000-8000-0000000000ab';
const TS = '2026-12-04T10:00:00.000Z';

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
  chatAccess: { default: 'work', models: { 'claude-haiku': 'read' } },
} as CliAgentView;

const thread: ChatThread = {
  id: THREAD_ID,
  tenantId: 'owner',
  title: 'Работа',
  target: { type: 'cli', agent: 'claude_cli' },
  accessMode: 'read',
  createdAt: TS,
  updatedAt: TS,
};

const session: ChatWorkSession = {
  threadId: THREAD_ID,
  jobId: JOB_ID,
  branch: 'feat/chat-fix-button',
  status: 'READY_FOR_REVIEW',
  filesChanged: 2,
  additions: 14,
  deletions: 3,
  previewStatus: 'running',
  previewUrl: `/preview/${JOB_ID}/`,
  previewError: null,
};

function envelope(type: string, data: unknown) {
  return { type, ts: TS, tenantId: 'owner', data };
}

describe('Режим /work в чате: индикатор вместо реплик, ветка-worktree, публикация', () => {
  const posted = vi.fn();
  const updated = vi.fn();
  const published = vi.fn();
  let socket: FakeSocket;

  async function render(current: ChatThread, work: ChatWorkSession | null = null) {
    posted.mockReset();
    updated.mockReset();
    published.mockReset();
    socket = new FakeSocket();
    await TestBed.configureTestingModule({
      imports: [ChatPanelComponent],
      providers: [
        ...provideWebTest({
          socket,
          api: {
            listCliAgents: () => Promise.resolve([cliAgent]),
            listCliAgentModels: () =>
              Promise.resolve([{ id: 'claude-opus' }, { id: 'claude-haiku' }]),
            listChatMessages: () => Promise.resolve([]),
            getChatWork: () => Promise.resolve({ threadId: THREAD_ID, session: work }),
            postChatMessage: (...args: never[]) => {
              posted(...args);
              return Promise.resolve({ thread: current });
            },
            updateChatThread: (id: string, patch: UpdateChatThreadRequest) => {
              updated(id, patch);
              return Promise.resolve({ ...current, ...patch });
            },
            publishJob: (jobId: string) => {
              published(jobId);
              return Promise.resolve({ jobId, status: 'PUBLISHED', mergeCommit: 'abc1234' });
            },
          },
        }),
        { provide: DialogsService, useValue: {} },
      ],
    }).compileComponents();
    TestBed.inject(RealtimeService).connect();
    const fixture = TestBed.createComponent(ChatPanelComponent);
    fixture.componentRef.setInput('thread', current);
    const root = fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(fixture.componentInstance.targetOptions().length).toBeGreaterThan(0);
    });
    return { fixture, root };
  }

  it('индикатор READ/WORK; /work из меню — PATCH треда без сообщений в ленте', async () => {
    const { fixture, root } = await render(thread);
    const indicator = root.querySelector<HTMLButtonElement>('[data-testid="composer-commands"]');
    expect(indicator?.textContent).toContain('READ');
    expect(indicator?.getAttribute('data-access')).toBe('read');

    const emitted: ChatThread[] = [];
    fixture.componentInstance.threadUpdated.subscribe((t) => emitted.push(t));
    await fixture.componentInstance.sendCommand('/work');
    expect(updated).toHaveBeenCalledWith(THREAD_ID, { accessMode: 'work' });
    expect(posted).not.toHaveBeenCalled();
    expect(emitted.at(-1)?.accessMode).toBe('work');

    fixture.componentRef.setInput('thread', { ...thread, accessMode: 'work' });
    await fixture.whenStable();
    expect(indicator?.textContent).toContain('WORK');
    expect(root.querySelectorAll('[data-testid="chat-message"]')).toHaveLength(0);
  });

  it('модели «только чтение» /work недоступен', async () => {
    const { fixture } = await render({
      ...thread,
      target: { type: 'cli', agent: 'claude_cli', modelId: 'claude-haiku' },
    });
    expect(fixture.componentInstance.workAllowed()).toBe(false);
    fixture.componentInstance.selectedTarget.set({
      type: 'cli',
      agent: 'claude_cli',
      modelId: 'claude-opus',
    });
    expect(fixture.componentInstance.workAllowed()).toBe(true);
  });

  it('плашка ветки: дифф, превью, «Опубликовать в main» закрывает ветку', async () => {
    const { fixture, root } = await render(
      { ...thread, accessMode: 'work', workJobId: JOB_ID },
      session,
    );
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="work-session-bar"]')).not.toBeNull();
    });
    expect(root.querySelector('[data-testid="work-branch"]')?.textContent).toContain(
      'feat/chat-fix-button',
    );
    expect(root.querySelector('[data-testid="work-diff"]')?.textContent).toContain('+14');
    expect(root.querySelector('[data-testid="work-preview"]')?.getAttribute('href')).toBe(
      `/preview/${JOB_ID}/`,
    );

    root.querySelector<HTMLButtonElement>('[data-testid="work-publish"]')?.click();
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(published).toHaveBeenCalledWith(JOB_ID);
      expect(root.querySelector('[data-testid="work-session-bar"]')).toBeNull();
    });
  });

  it('событие chat.work.updated обновляет плашку (агент ещё работает — публиковать рано)', async () => {
    const { fixture, root } = await render({ ...thread, accessMode: 'work' });
    expect(root.querySelector('[data-testid="work-session-bar"]')).toBeNull();
    socket.serverEmit(
      'chat.work.updated',
      envelope('chat.work.updated', {
        threadId: THREAD_ID,
        session: { ...session, status: 'RUNNING', previewStatus: 'building', previewUrl: null },
      }),
    );
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(root.querySelector('[data-testid="work-preview-building"]')).not.toBeNull();
    });
    expect(root.querySelector<HTMLButtonElement>('[data-testid="work-publish"]')?.disabled).toBe(
      true,
    );
  });
});
