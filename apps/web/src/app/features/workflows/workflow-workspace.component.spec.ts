import { TestBed } from '@angular/core/testing';
import { RouterTestingHarness } from '@angular/router/testing';
import type { RealtimeEnvelope, RunStepView, RunView, WorkflowRun } from '@elsync/shared';
import { RealtimeService } from '../../core/realtime.service';
import {
  NODE_BW,
  NODE_CATALOG,
  NODE_RECEIVER,
  NODE_SOURCE,
  RUN_ID,
  WORKFLOW_DETAIL,
  WORKFLOW_ID,
} from '../../testing/fixtures';
import { FakeSocket, provideWebTest } from '../../testing/test-providers';
import { WorkflowWorkspaceComponent } from './workflow-workspace.component';

function progressEnvelope(done: number): RealtimeEnvelope<'workflow.run.progress'> {
  return {
    type: 'workflow.run.progress',
    ts: '2026-11-29T10:00:00.000Z',
    tenantId: 'owner',
    data: {
      workflowRunId: RUN_ID,
      status: done === 100 ? 'SUCCEEDED' : 'RUNNING',
      itemsTotal: 100,
      itemsDone: done,
      itemsFailed: 0,
      perNode: {
        [NODE_SOURCE]: { done, failed: 0 },
        [NODE_BW]: { done, failed: 0 },
        [NODE_RECEIVER]: { done, failed: 0 },
      },
    },
  };
}

describe('WorkflowWorkspaceComponent: прогресс из realtime', () => {
  it('счётчики узлов обновляются из события workflow.run.progress (Socket.IO)', async () => {
    const socket = new FakeSocket();
    TestBed.configureTestingModule({
      providers: provideWebTest({
        socket,
        routes: [{ path: 'workflows/:id', component: WorkflowWorkspaceComponent }],
        api: {
          getWorkflow: () => Promise.resolve(WORKFLOW_DETAIL),
          listNodes: () => Promise.resolve(NODE_CATALOG),
        },
      }),
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/workflows/${WORKFLOW_ID}`, WorkflowWorkspaceComponent);
    const root = harness.routeNativeElement as HTMLElement;
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(root.querySelectorAll('[data-node-id]')).toHaveLength(3);
    });

    // Сокет подключает оболочка (ShellStoreService.init); здесь — напрямую.
    const realtime = TestBed.inject(RealtimeService);
    realtime.connect();
    await vi.waitFor(() => expect(socket.emitted.length).toBeGreaterThan(0));
    expect(socket.emitted).toContainEqual({
      event: 'subscribe',
      args: [{ room: `workflow:${WORKFLOW_ID}` }],
    });

    const counter = (id: string): string =>
      root
        .querySelector(`[data-node-id="${id}"] [data-testid="node-counter"]`)
        ?.textContent?.replace(/\s+/g, ' ')
        .trim() ?? '';

    socket.serverEmit('workflow.run.progress', progressEnvelope(37));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(counter(NODE_BW)).toContain('37 / 100');
    });

    socket.serverEmit('workflow.run.progress', progressEnvelope(100));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(counter(NODE_RECEIVER)).toContain('100 / 100');
    });
    expect(root.querySelector('[data-testid="run-progress-bar"]')?.textContent).toContain('100');
  });

  it('некорректный конверт игнорируется и не ломает поток событий', async () => {
    const socket = new FakeSocket();
    TestBed.configureTestingModule({ providers: provideWebTest({ socket }) });
    const realtime = TestBed.inject(RealtimeService);
    const received: number[] = [];
    realtime.on('workflow.run.progress').subscribe((p) => received.push(p.itemsDone));
    realtime.connect();
    await vi.waitFor(() => expect(realtime.connected()).toBe(true));

    socket.serverEmit('workflow.run.progress', {
      ...progressEnvelope(5),
      data: { itemsTotal: -1 },
    });
    socket.serverEmit('workflow.run.progress', progressEnvelope(6));
    await vi.waitFor(() => expect(received).toEqual([6]));
  });
});

describe('WorkflowWorkspaceComponent: step_confirm', () => {
  const STEP_ID = '01937a5e-0010-7000-8000-000000000010';
  const workflowRun = {
    id: RUN_ID,
    status: 'AWAITING_CONFIRM',
    itemsTotal: 5,
    itemsDone: 0,
    itemsFailed: 0,
  } as WorkflowRun;
  const runView = {
    id: RUN_ID,
    status: 'AWAITING_CONFIRM',
    itemsTotal: 5,
    itemsDone: 0,
    itemsFailed: 0,
  } as RunView;
  const step = {
    id: STEP_ID,
    runId: RUN_ID,
    nodeId: NODE_BW,
    itemLabel: 'photo-1.jpg',
    status: 'AWAITING_CONFIRM',
  } as RunStepView;

  it('показывает карточку ожидающего шага и отправляет решение', async () => {
    const confirm = vi.fn(() => Promise.resolve({ ...runView, status: 'QUEUED' } as RunView));
    TestBed.configureTestingModule({
      providers: provideWebTest({
        routes: [{ path: 'workflows/:id', component: WorkflowWorkspaceComponent }],
        api: {
          getWorkflow: () => Promise.resolve(WORKFLOW_DETAIL),
          listNodes: () => Promise.resolve(NODE_CATALOG),
          listWorkflowRuns: () => Promise.resolve([workflowRun]),
          listRunSteps: () => Promise.resolve([step]),
          confirmRunStep: confirm,
        },
      }),
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/workflows/${WORKFLOW_ID}`, WorkflowWorkspaceComponent);
    const root = harness.routeNativeElement as HTMLElement;

    await vi.waitFor(() => {
      harness.detectChanges();
      const card = root.querySelector('[data-testid="step-confirm-card"]');
      expect(card?.textContent).toContain('photo-1.jpg');
      expect(card?.textContent).toContain('Ч/б (sharp)');
    });
    expect(root.querySelector('[data-testid="run-cancel"]')).not.toBeNull();

    (root.querySelector('[data-testid="step-confirm-continue"]') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(root.querySelector('[data-testid="step-confirm-card"]')).toBeNull();
    });
    expect(confirm).toHaveBeenCalledWith(RUN_ID, STEP_ID, 'continue');
  });
});
