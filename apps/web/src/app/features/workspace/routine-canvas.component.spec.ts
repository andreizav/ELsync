import { TestBed } from '@angular/core/testing';
import type { RunProgress } from '@elsync/shared';
import {
  CATALOG,
  NODE_BW,
  NODE_RECEIVER,
  NODE_SOURCE,
  RUN_ID,
  SCENARIO_GRAPH,
} from '../../testing/fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { RoutineCanvasComponent } from './routine-canvas.component';

function progress(done: number, perNode: RunProgress['perNode']): RunProgress {
  return {
    runId: RUN_ID,
    status: 'RUNNING',
    itemsTotal: 100,
    itemsDone: done,
    itemsFailed: 0,
    perNode,
  };
}

describe('RoutineCanvasComponent (@foblex/flow)', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [RoutineCanvasComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(RoutineCanvasComponent);
    fixture.componentRef.setInput('graph', SCENARIO_GRAPH);
    fixture.componentRef.setInput('elements', CATALOG);
    await fixture.whenStable();
    return fixture;
  }

  const nodeEl = (root: HTMLElement, id: string): HTMLElement => {
    const el = root.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    if (!el) throw new Error(`узел ${id} не отрисован`);
    return el;
  };

  it('рисует три узла; DEMO-узел — с классом и бейджем DEMO, опубликованные — «Опубликовано»', async () => {
    const root = (await render()).nativeElement as HTMLElement;
    expect(root.querySelectorAll('[data-node-id]')).toHaveLength(3);

    const demo = nodeEl(root, NODE_BW);
    expect(demo.classList).toContain('els-flow-node--demo');
    expect(demo.querySelector('[data-testid="node-status-badge"]')?.textContent?.trim()).toBe(
      'DEMO',
    );

    const source = nodeEl(root, NODE_SOURCE);
    expect(source.classList).not.toContain('els-flow-node--demo');
    expect(source.classList).toContain('els-flow-node--published');
    expect(source.querySelector('[data-testid="node-status-badge"]')?.textContent?.trim()).toBe(
      'Опубликовано',
    );
  });

  it('счётчики узлов done/total следуют за прогрессом запуска', async () => {
    const fixture = await render();
    const root = fixture.nativeElement as HTMLElement;
    const counter = (id: string): string =>
      nodeEl(root, id)
        .querySelector('[data-testid="node-counter"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim() ?? '';

    fixture.componentRef.setInput(
      'runProgress',
      progress(86, {
        [NODE_SOURCE]: { done: 87, failed: 0 },
        [NODE_BW]: { done: 87, failed: 0 },
        [NODE_RECEIVER]: { done: 86, failed: 0 },
      }),
    );
    await fixture.whenStable();
    expect(counter(NODE_SOURCE)).toContain('87 / 100');
    expect(counter(NODE_RECEIVER)).toContain('86 / 100');

    fixture.componentRef.setInput(
      'runProgress',
      progress(100, {
        [NODE_SOURCE]: { done: 100, failed: 0 },
        [NODE_BW]: { done: 99, failed: 1 },
        [NODE_RECEIVER]: { done: 99, failed: 0 },
      }),
    );
    await fixture.whenStable();
    expect(counter(NODE_SOURCE)).toContain('100 / 100');
    expect(nodeEl(root, NODE_BW).querySelector('[data-testid="node-error-badge"]')).not.toBeNull();
  });
});
