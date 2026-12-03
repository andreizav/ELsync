import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Alert, AlertActionRequest, UserInputAnswer, UserInputRequest } from '@elsync/shared';
import { RealtimeService } from '../../../core/realtime.service';
import { AgentJobSession } from '../../agent-job/agent-job.session';
import { UserInputCardComponent } from '../../agent-job/user-input-card.component';
import { RUN_ID, WORKFLOW_ID } from '../../../testing/fixtures';
import { MOCK_ALERTS, MOCK_INPUT_KINDS, MOCK_RUNS } from '../../../testing/mock-fixtures';
import { FakeSocket, provideWebTest } from '../../../testing/test-providers';
import { AlertChatCardComponent } from './alert-chat-card.component';
import { ConsoleAttentionComponent } from '../console-attention.component';
import { RunChatCardComponent } from './run-chat-card.component';

const ALERT = MOCK_ALERTS[0] as Alert;
const kind = (k: UserInputRequest['kind']): UserInputRequest => {
  const found = MOCK_INPUT_KINDS.find((r) => r.kind === k);
  if (!found) throw new Error(k);
  return found;
};

function envelope(type: string, data: unknown) {
  return { type, ts: '2026-12-01T09:30:00.000Z', tenantId: 'owner', data };
}

describe('V3-11: интерактивные карточки ленты пульта', () => {
  let actions: AlertActionRequest[];
  let replies: string[];
  let answers: UserInputAnswer[];
  let secrets: string[];
  let socket: FakeSocket;

  async function setup<T>(
    component: Type<T>,
    inputs: Record<string, unknown>,
    extra: unknown[] = [],
  ) {
    actions = [];
    replies = [];
    answers = [];
    secrets = [];
    socket = new FakeSocket();
    await TestBed.configureTestingModule({
      imports: [component],
      providers: [
        ...provideWebTest({
          socket,
          api: {
            listAlerts: () => Promise.resolve([ALERT]),
            listUserInputRequests: () => Promise.resolve([kind('CHOICE'), kind('SECRET')]),
            getRun: () => Promise.resolve(MOCK_RUNS[0]),
            applyAlertAction: ((id: string, body: AlertActionRequest) => {
              actions.push(body);
              return Promise.resolve({ ...ALERT, id, status: 'RESOLVED' });
            }) as never,
            replyAlert: ((id: string, body: { text: string }) => {
              replies.push(body.text);
              return Promise.resolve({ ...ALERT, id, status: 'RESOLVED' });
            }) as never,
            answerUserInput: ((id: string, body: UserInputAnswer) => {
              answers.push(body);
              return Promise.resolve({ ...kind('CHOICE'), id, status: 'ANSWERED' });
            }) as never,
            submitUserInputSecret: ((_id: string, value: string) => {
              secrets.push(value);
              return Promise.resolve({ secretId: RUN_ID, last4: 'abcd' });
            }) as never,
          },
        }),
        ...(extra as never[]),
      ],
    }).compileComponents();
    TestBed.inject(RealtimeService).connect();
    const fixture = TestBed.createComponent(component);
    for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
    const root = fixture.nativeElement as HTMLElement;
    const stable = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await stable();
    return { fixture, root, stable };
  }

  const q = <E extends Element = HTMLElement>(root: HTMLElement, id: string): E => {
    const el = root.querySelector<E>(`[data-testid="${id}"]`);
    if (!el) throw new Error(`нет ${id}`);
    return el;
  };

  it('алерт: кнопки retry / skip_step / abort_run; решение → RESOLVED', async () => {
    const { root, stable } = await setup(AlertChatCardComponent, { alertId: ALERT.id });
    await vi.waitFor(async () => {
      await stable();
      expect(q(root, 'alert-card-status').textContent).toContain('Открыт');
    });
    for (const a of ['retry', 'skip_step', 'abort_run']) {
      expect(root.querySelector(`[data-testid="alert-card-action-${a}"]`)).not.toBeNull();
    }
    q<HTMLButtonElement>(root, 'alert-card-action-skip_step').click();
    await vi.waitFor(async () => {
      await stable();
      expect(q(root, 'alert-card-status').textContent).toContain('Решён');
    });
    expect(actions).toEqual([{ action: 'skip_step' }]);
    expect(root.querySelector('[data-testid="alert-card-action-retry"]')).toBeNull();
  });

  it('алерт: свободный ответ текстом (POST /alerts/:id/reply)', async () => {
    const { root, stable } = await setup(AlertChatCardComponent, {
      alertId: ALERT.id,
      initial: ALERT,
    });
    const input = q<HTMLInputElement>(root, 'alert-card-reply-input');
    input.value = 'Пропусти CMYK-файлы';
    input.dispatchEvent(new Event('input'));
    await stable();
    q<HTMLButtonElement>(root, 'alert-card-reply-send').click();
    await vi.waitFor(() => expect(replies).toEqual(['Пропусти CMYK-файлы']));
  });

  it('запуск: живой прогресс из workflow.run.progress и «Показать граф»', async () => {
    const { fixture, root, stable } = await setup(RunChatCardComponent, { workflowRunId: RUN_ID });
    await vi.waitFor(async () => {
      await stable();
      expect(root.querySelector('[data-testid="run-card-progress"]')).not.toBeNull();
    });
    socket.serverEmit(
      'workflow.run.progress',
      envelope('workflow.run.progress', {
        workflowRunId: RUN_ID,
        status: 'RUNNING',
        itemsTotal: 10,
        itemsDone: 4,
        itemsFailed: 1,
        perNode: {},
      }),
    );
    await stable();
    expect(q(root, 'run-card-progress').getAttribute('aria-valuenow')).toBe('50');
    expect(q(root, 'run-card-counts').textContent).toContain('4 / 10');

    const shown: string[] = [];
    fixture.componentInstance.showGraph.subscribe((id) => shown.push(id));
    q<HTMLButtonElement>(root, 'run-card-show-graph').click();
    expect(shown).toEqual([WORKFLOW_ID]);
  });

  it('UserInputCard без сессии: CHOICE и маскированный SECRET уходят прямо в API, answered', async () => {
    const choice = await setup(UserInputCardComponent, { request: kind('CHOICE') });
    const answered: string[] = [];
    choice.fixture.componentInstance.answered.subscribe((id) => answered.push(id));
    await choice.fixture.componentInstance.answer({ choiceIds: ['bw'] });
    expect(answers).toEqual([{ requestId: kind('CHOICE').id, choiceIds: ['bw'] }]);
    expect(answered).toEqual([kind('CHOICE').id]);
  });

  it('UserInputCard без сессии: SECRET — маскированное поле, значение не остаётся в карточке', async () => {
    const { fixture, root } = await setup(UserInputCardComponent, { request: kind('SECRET') });
    expect(root.querySelector('input[type="password"]')).not.toBeNull();
    fixture.componentInstance.secret = 'bot-token-1234';
    await fixture.componentInstance.submitSecret();
    expect(secrets).toEqual(['bot-token-1234']);
    expect(fixture.componentInstance.secret).toBe('');
  });

  it('UserInputCard с сессией задачи (/jobs/:id): ответ идёт через AgentJobSession', async () => {
    const session = { answer: vi.fn(() => Promise.resolve(true)), error: () => null };
    const { fixture } = await setup(UserInputCardComponent, { request: kind('TEXT') }, [
      { provide: AgentJobSession, useValue: session },
    ]);
    await fixture.componentInstance.answer({ text: '_bw' });
    expect(session.answer).toHaveBeenCalledOnce();
    expect(answers).toEqual([]);
  });

  it('«Требует внимания»: открытые алерты и ожидающие запросы + WS alert.created', async () => {
    const { root, stable } = await setup(ConsoleAttentionComponent, {});
    await vi.waitFor(async () => {
      await stable();
      expect(root.querySelectorAll('[data-testid="alert-card"]')).toHaveLength(1);
      expect(root.querySelectorAll('[data-testid="user-input-card"]')).toHaveLength(2);
    });
    socket.serverEmit(
      'alert.created',
      envelope('alert.created', { ...ALERT, id: '01937a5e-00a9-7000-8000-0000000000b0' }),
    );
    await stable();
    expect(root.querySelectorAll('[data-testid="alert-card"]')).toHaveLength(2);
  });
});
