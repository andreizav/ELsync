import { TestBed } from '@angular/core/testing';
import type { PayloadSnapshotView, RunStepView, RunStepsQuery } from '@elsync/shared';
import { RealtimeService } from '../../core/realtime.service';
import {
  NODE_BW,
  NODE_RECEIVER,
  NODE_SOURCE,
  RUN_ID,
  SCENARIO_GRAPH,
} from '../../testing/fixtures';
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

const SNAPSHOT: PayloadSnapshotView = {
  id: SNAP_IN,
  runId: RUN_ID,
  kind: 'image',
  itemKey: 'photo-1',
  producedBy: { nodeId: NODE_SOURCE, elementKey: 'gdrive.folder.source', elementVersion: '1.0.0' },
  lineage: [],
  meta: { mime: 'image/jpeg' },
  files: [
    {
      uri: 'file:///var/elsync/artifacts/r/p/photo-1.jpg',
      mime: 'image/jpeg',
      sizeBytes: 2048,
      sha256: 'a'.repeat(64),
      name: 'photo-1.jpg',
    },
  ],
  data: 'начало длинного текста',
  dataBytes: 300_000,
  dataTruncated: true,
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

  it('«Вход» загружает снапшот: файлы ссылками, усечённый data с предупреждением', async () => {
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
    const snap = root.querySelector('[data-testid="run-log-snapshot"]')?.textContent ?? '';
    expect(snap).toContain('photo-1.jpg · image/jpeg · 2.0 KB');
    expect(snap).toContain('начало длинного текста');
    expect(snap).toContain('293.0 KB');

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
