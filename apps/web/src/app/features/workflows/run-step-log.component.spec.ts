import { TestBed } from '@angular/core/testing';
import type { ExecutionSnapshotView, RunStepView, RunStepsQuery } from '@elsync/shared';
import { RealtimeService } from '../../core/realtime.service';
import {
  NODE_BW,
  NODE_RECEIVER,
  NODE_SOURCE,
  RUN_ID,
  SCENARIO_GRAPH,
} from '../../testing/fixtures';
import { EXECUTION_ITEMS } from '../../testing/execution-data-fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { RunStepLogComponent, groupStepsByItem } from './run-step-log.component';

const SNAP_IN = '01937a5e-9000-7000-8000-000000000001';
const SNAP_OUT = '01937a5e-9000-7000-8000-000000000002';
let seq = 0;

function step(overrides: Partial<RunStepView>): RunStepView {
  seq += 1;
  return {
    id: `01937a5e-a000-7000-8000-${String(seq).padStart(12, '0')}`,
    runId: RUN_ID,
    runItemId: '01937a5e-b000-7000-8000-000000000001',
    itemKey: 'photo-1',
    itemLabel: 'photo-1.jpg',
    nodeId: NODE_SOURCE,
    status: 'SUCCEEDED',
    attempt: 1,
    inputSnapshotId: null,
    outputSnapshotId: null,
    error: null,
    startedAt: '2026-11-29T10:00:00.000Z',
    finishedAt: '2026-11-29T10:00:01.000Z',
    durationMs: 1200,
    ...overrides,
  };
}

const STEPS: RunStepView[] = [
  step({ itemKey: 'photo-1', nodeId: NODE_SOURCE }),
  step({
    itemKey: 'photo-1',
    nodeId: NODE_BW,
    inputSnapshotId: SNAP_IN,
    outputSnapshotId: SNAP_OUT,
    durationMs: 350,
  }),
  step({ itemKey: 'photo-2', itemLabel: 'photo-2.jpg', nodeId: NODE_SOURCE }),
  step({
    itemKey: 'photo-2',
    itemLabel: 'photo-2.jpg',
    nodeId: NODE_BW,
    status: 'FAILED',
    attempt: 3,
    inputSnapshotId: SNAP_IN,
    error: { code: 'IMAGE_DECODE_FAILED', message: 'Не удалось декодировать JPEG' },
  }),
];

const SNAPSHOT: ExecutionSnapshotView = {
  id: SNAP_IN,
  workflowRunId: RUN_ID,
  nodeId: NODE_BW,
  items: EXECUTION_ITEMS.slice(0, 2),
  truncated: true,
  itemsBytes: 300_000,
  ports: { main: 1, false: 1 },
  legacy: true,
  createdAt: '2026-11-29T10:00:00.000Z',
};

function setup(options: { failingSnapshot?: boolean } = {}) {
  const stepQueries: Partial<RunStepsQuery>[] = [];
  const snapshotCalls: string[] = [];
  TestBed.configureTestingModule({
    providers: provideWebTest({
      api: {
        listRunSteps: ((_runId: string, query: Partial<RunStepsQuery>) => {
          stepQueries.push(query);
          const list = query.status ? STEPS.filter((s) => s.status === query.status) : STEPS;
          return Promise.resolve(list);
        }) as never,
        getRunSnapshot: ((_runId: string, snapshotId: string) => {
          snapshotCalls.push(snapshotId);
          return options.failingSnapshot
            ? Promise.reject(new Error('сеть недоступна'))
            : Promise.resolve(SNAPSHOT);
        }) as never,
      },
    }),
  });
  const fixture = TestBed.createComponent(RunStepLogComponent);
  fixture.componentRef.setInput('runId', RUN_ID);
  fixture.componentRef.setInput('graph', SCENARIO_GRAPH);
  fixture.componentRef.setInput('runStatus', 'PAUSED_ALERT');
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, root, stepQueries, snapshotCalls };
}

describe('groupStepsByItem', () => {
  it('группирует шаги по item в порядке появления, ошибка — итог item', () => {
    const groups = groupStepsByItem(STEPS);
    expect(groups.map((g) => [g.itemKey, g.status, g.steps.length])).toEqual([
      ['photo-1', 'SUCCEEDED', 2],
      ['photo-2', 'FAILED', 2],
    ]);
  });
});

describe('RunStepLogComponent', () => {
  it('items → шаги: подписи узлов из графа, длительность, попытка и ошибка упавшего шага', async () => {
    const { fixture, root } = setup();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelectorAll('[data-testid="run-log-item"]')).toHaveLength(2);
    });
    const failedItem = root.querySelector<HTMLDetailsElement>('[data-item-key="photo-2"]');
    const okItem = root.querySelector<HTMLDetailsElement>('[data-item-key="photo-1"]');
    expect(failedItem?.open).toBe(true);
    expect(okItem?.open).toBe(false);
    const text = failedItem?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain('Ч/б (sharp)');
    expect(text).toContain('попытка 3');
    expect(root.querySelector('[data-testid="run-log-error"]')?.textContent).toContain(
      'IMAGE_DECODE_FAILED: Не удалось декодировать JPEG',
    );
    expect(okItem?.textContent).toContain('350 мс');
    expect(okItem?.textContent).toContain('1.2 с');
  });

  it('«Вход» загружает снапшот V3: батч items в просмотрщике, порты, усечение с предупреждением', async () => {
    const { fixture, root, snapshotCalls } = setup();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('[data-testid="run-log-input"]')).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>('[data-testid="run-log-input"]')?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('[data-testid="run-log-truncated"]')).not.toBeNull();
    });
    expect(snapshotCalls).toEqual([SNAP_IN]);
    const box = root.querySelector('[data-testid="run-log-snapshot"]');
    // V3-13: батч INodeExecutionData[] в <els-execution-data-viewer>, счётчики портов, V2-метка
    expect(box?.querySelector('els-execution-data-viewer')).not.toBeNull();
    expect(box?.querySelectorAll('[data-testid="exec-item"]')).toHaveLength(2);
    const ports = [...(box?.querySelectorAll('[data-testid="run-log-ports"] [data-port]') ?? [])];
    expect(ports.map((p) => p.textContent?.trim())).toEqual(['main: 1', 'false: 1']);
    expect(box?.querySelector('[data-testid="run-log-legacy"]')).not.toBeNull();
    expect(box?.textContent).toContain('293.0 KB');

    // Повторный клик сворачивает без нового запроса
    root.querySelector<HTMLButtonElement>('[data-testid="run-log-input"]')?.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="run-log-snapshot"]')).toBeNull();
    expect(snapshotCalls).toHaveLength(1);
  });

  it('ошибка загрузки снапшота показывается, а не глотается', async () => {
    const { fixture, root } = setup({ failingSnapshot: true });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('[data-testid="run-log-input"]')).not.toBeNull();
    });
    root.querySelector<HTMLButtonElement>('[data-testid="run-log-input"]')?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelector('[data-testid="run-log-snapshot"] [role="alert"]')).not.toBeNull();
    });
  });

  it('«Только ошибки» запрашивает status=FAILED; workflow.run.step.updated перечитывает журнал', async () => {
    const { fixture, root, stepQueries } = setup();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(stepQueries.length).toBeGreaterThan(0);
    });

    root.querySelector<HTMLInputElement>('[data-testid="run-log-only-failed"]')?.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(root.querySelectorAll('[data-testid="run-log-item"]')).toHaveLength(1);
    });
    expect(stepQueries.at(-1)).toMatchObject({ status: 'FAILED', offset: 0 });

    const before = stepQueries.length;
    await TestBed.inject(RealtimeService).handleIncoming({
      type: 'workflow.run.step.updated',
      ts: '2026-11-29T10:00:02.000Z',
      tenantId: 'owner',
      data: {
        workflowRunId: RUN_ID,
        stepId: STEPS[3]?.id,
        nodeId: NODE_RECEIVER,
        rootItemId: STEPS[3]?.runItemId,
        itemKey: 'photo-2',
        status: 'RUNNING',
        attempt: 4,
      },
    });
    await vi.waitFor(() => expect(stepQueries.length).toBe(before + 1), { timeout: 2000 });
  });
});
