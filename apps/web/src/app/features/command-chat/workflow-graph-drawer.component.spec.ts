import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  workflowRunFromRunView,
  type UpdateWorkflowRequest,
  type WorkflowRun,
} from '@elsync/shared';
import { RealtimeService } from '../../core/realtime.service';
import { NODE_SOURCE, RUN_ID, WORKFLOW_DETAIL, WORKFLOW_ID } from '../../testing/fixtures';
import { MOCK_RUNS } from '../../testing/mock-fixtures';
import { FakeSocket, provideWebTest } from '../../testing/test-providers';
import { WorkflowChatCardComponent } from './cards/workflow-chat-card.component';
import { WorkflowGraphDrawerComponent } from './workflow-graph-drawer.component';

const LAST_RUN: WorkflowRun = workflowRunFromRunView(MOCK_RUNS[0] ?? (null as never), null);
const NEW_RUN_ID = '01937a5e-8f00-7c3a-9b1e-2d4c6e8f0a99';

function envelope(type: string, data: unknown) {
  return { type, ts: '2026-12-01T09:30:00.000Z', tenantId: 'owner', data };
}

describe('V3-10: карточка сценария и выдвижной граф', () => {
  let patches: UpdateWorkflowRequest[];
  let clones: string[];
  let runs: string[];
  let socket: FakeSocket;

  async function setup<T>(component: Type<T>) {
    patches = [];
    clones = [];
    runs = [];
    socket = new FakeSocket();
    await TestBed.configureTestingModule({
      imports: [component],
      providers: provideWebTest({
        socket,
        api: {
          getWorkflow: () => Promise.resolve(WORKFLOW_DETAIL),
          listWorkflowRuns: () => Promise.resolve([LAST_RUN]),
          listRunSteps: () => Promise.resolve([]),
          updateWorkflow: ((id: string, body: UpdateWorkflowRequest) => {
            patches.push(body);
            return Promise.resolve({ ...WORKFLOW_DETAIL.workflow, id, ...body });
          }) as never,
          cloneWorkflow: ((id: string) => {
            clones.push(id);
            return Promise.resolve({
              workflow: { ...WORKFLOW_DETAIL.workflow, id: NEW_RUN_ID, name: 'Ч/б фото (копия)' },
              draftVersion: WORKFLOW_DETAIL.draftVersion,
              missingNodes: [],
            });
          }) as never,
          startWorkflowRun: ((id: string) => {
            runs.push(id);
            return Promise.resolve({ ...LAST_RUN, id: NEW_RUN_ID, status: 'QUEUED' });
          }) as never,
        },
      }),
    }).compileComponents();
    TestBed.inject(RealtimeService).connect();
    const fixture = TestBed.createComponent(component);
    fixture.componentRef.setInput('workflowId', WORKFLOW_ID);
    const root = fixture.nativeElement as HTMLElement;
    const stable = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, root, stable };
  }

  const q = <E extends Element = HTMLElement>(root: HTMLElement, id: string): E => {
    const el = root.querySelector<E>(`[data-testid="${id}"]`);
    if (!el) throw new Error(`нет ${id}`);
    return el;
  };

  it('карточка: имя, статус, последний запуск; ▶, вкл/выкл, ⧉ и «Показать граф»', async () => {
    const { fixture, root, stable } = await setup(WorkflowChatCardComponent);
    await vi.waitFor(async () => {
      await stable();
      expect(q(root, 'workflow-card-name').textContent).toContain(WORKFLOW_DETAIL.workflow.name);
    });
    expect(q(root, 'workflow-card-last-run').textContent).toContain('Последний запуск');
    expect(q<HTMLAnchorElement>(root, 'workflow-card-fullscreen').getAttribute('href')).toBe(
      `/workflows/${WORKFLOW_ID}`,
    );

    const shown: string[] = [];
    fixture.componentInstance.showGraph.subscribe((id) => shown.push(id));
    q<HTMLButtonElement>(root, 'workflow-card-show-graph').click();
    expect(shown).toEqual([WORKFLOW_ID]);

    q<HTMLButtonElement>(root, 'workflow-card-run').click();
    await vi.waitFor(() => expect(runs).toEqual([WORKFLOW_ID]));

    await stable();
    const toggle = q<HTMLInputElement>(root, 'workflow-card-enabled');
    toggle.checked = !WORKFLOW_DETAIL.workflow.enabled;
    toggle.dispatchEvent(new Event('change'));
    await vi.waitFor(() =>
      expect(patches).toEqual([{ enabled: !WORKFLOW_DETAIL.workflow.enabled }]),
    );

    await stable();
    q<HTMLButtonElement>(root, 'workflow-card-clone').click();
    await vi.waitFor(() => expect(clones).toEqual([WORKFLOW_ID]));
  });

  it('граф: холст с узлами, журнал последнего запуска, живой прогресс комнаты workflow:<id>', async () => {
    const { fixture, root, stable } = await setup(WorkflowGraphDrawerComponent);
    await vi.waitFor(async () => {
      await stable();
      expect(root.querySelectorAll('[data-node-id]')).toHaveLength(3);
    });
    expect(
      socket.emitted.some((e) => JSON.stringify(e.args).includes(`workflow:${WORKFLOW_ID}`)),
    ).toBe(true);
    expect(fixture.componentInstance.runId()).toBe(RUN_ID);
    expect(root.querySelector('[data-testid="graph-drawer-run-log"]')).not.toBeNull();

    q<HTMLButtonElement>(root, 'graph-drawer-run').click();
    await vi.waitFor(() => expect(fixture.componentInstance.runId()).toBe(NEW_RUN_ID));

    socket.serverEmit(
      'workflow.run.progress',
      envelope('workflow.run.progress', {
        workflowRunId: NEW_RUN_ID,
        status: 'RUNNING',
        itemsTotal: 12,
        itemsDone: 5,
        itemsFailed: 0,
        perNode: { [NODE_SOURCE]: { done: 6, failed: 0 } },
      }),
    );
    await stable();
    expect(q(root, 'graph-drawer-progress').textContent).toContain('5 / 12');

    const closed: unknown[] = [];
    fixture.componentInstance.closed.subscribe(() => closed.push(1));
    q<HTMLButtonElement>(root, 'graph-drawer-close').click();
    expect(closed).toHaveLength(1);

    q<HTMLButtonElement>(root, 'graph-drawer-clone').click();
    await vi.waitFor(() => expect(clones).toEqual([WORKFLOW_ID]));
  });
});
