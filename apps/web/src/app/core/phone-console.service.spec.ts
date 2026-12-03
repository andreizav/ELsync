import { TestBed } from '@angular/core/testing';
import type { ChatThread } from '@elsync/shared';
import { provideWebTest } from '../testing/test-providers';
import { PhoneConsoleService } from './phone-console.service';
import { ShellStoreService } from './shell-store.service';

const WF = '01937a5e-0001-7000-8000-000000000001';
const TS = '2026-12-03T10:00:00.000Z';

const thread = (id: string, title: string, routineId?: string): ChatThread => ({
  id,
  tenantId: 'owner',
  title,
  mode: 'CHAT_ONLY',
  target: { type: 'cli', agent: 'claude_cli' },
  ...(routineId && { routineId }),
  createdAt: TS,
  updatedAt: TS,
});

const GENERAL = thread('01937a5e-0000-7000-8000-00000000000a', 'Общий');
const FLOW = thread('01937a5e-0000-7000-8000-00000000000b', 'Про сценарий', WF);

describe('PhoneConsoleService (V3-11a)', () => {
  beforeEach(() => localStorage.clear());

  function setup() {
    TestBed.configureTestingModule({
      providers: provideWebTest({
        api: { listChatThreads: () => Promise.resolve([FLOW, GENERAL]) },
      }),
    });
    return { phone: TestBed.inject(PhoneConsoleService), store: TestBed.inject(ShellStoreService) };
  }

  it('вкладки: чат всегда первый, экран открывается один раз, закрытие возвращает на соседа', () => {
    const { phone } = setup();
    const node = {
      kind: 'node',
      workflowId: WF,
      nodeId: 'wa',
      nodeKey: 'whatsapp.baileys.trigger',
    } as const;
    phone.openScreen(node);
    phone.openScreen({ kind: 'settings', section: 'providers' });
    phone.openScreen(node);
    expect(phone.tabs().map((t) => t.id)).toEqual(['chat', `node:${WF}:wa`, 'settings:providers']);
    expect(phone.activeTabId()).toBe(`node:${WF}:wa`);

    phone.closeTab(`node:${WF}:wa`);
    expect(phone.activeTabId()).toBe('chat');
    phone.closeTab('chat');
    expect(phone.tabs()[0]?.id).toBe('chat');
  });

  it('лишние вкладки вытесняются, команда устройства-пульта исполняется так же', () => {
    const { phone } = setup();
    phone.toggle(false);
    for (const section of ['providers', 'models', 'prices', 'usage', 'cli'] as const) {
      phone.execute({ type: 'open_screen', screen: { kind: 'settings', section } });
    }
    expect(phone.tabs().map((t) => t.id)).toEqual([
      'chat',
      'settings:models',
      'settings:prices',
      'settings:usage',
      'settings:cli',
    ]);
    expect(phone.open()).toBe(true);
  });

  it('тред по контексту: обзор — общий, сценарий — его тред, «новый» запоминается', async () => {
    const { phone, store } = setup();
    await phone.loadThreads();
    expect(phone.activeThread()?.id).toBe(GENERAL.id);

    await store.setConsoleContext({ surface: 'workflow', scopeType: 'WORKFLOW', workflowId: WF });
    expect(phone.activeThread()?.id).toBe(FLOW.id);
    expect(phone.contextWorkflowId()).toBe(WF);

    phone.selectThread(null);
    expect(phone.activeThread()).toBeNull();
    await store.setConsoleContext({ surface: 'settings', scopeType: 'PROJECT', section: 'cli' });
    expect(phone.activeThread()).toBeNull();
    await store.setConsoleContext({ surface: 'workflow', scopeType: 'WORKFLOW', workflowId: WF });
    expect(phone.activeThread()).toBeNull();
    expect(JSON.parse(localStorage.getItem('elsync.console.threadByContext') ?? '{}')).toEqual({
      [`workflow:${WF}`]: '__new__',
    });
  });
});
