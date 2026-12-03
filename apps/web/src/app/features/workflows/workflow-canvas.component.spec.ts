import { TestBed } from '@angular/core/testing';
import type { WorkflowRunProgress } from '@elsync/shared';
import {
  NODE_BW,
  NODE_CATALOG,
  NODE_RECEIVER,
  NODE_SOURCE,
  RUN_ID,
  WORKFLOW_GRAPH,
} from '../../testing/fixtures';
import {
  FLOW_CATALOG,
  FLOW_GRAPH,
  FLOW_IF,
  FLOW_MERGE,
  FLOW_PORT_COUNTS,
} from '../../testing/flow-fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { WorkflowCanvasComponent, parseConnectorId } from './workflow-canvas.component';

function progress(done: number, perNode: WorkflowRunProgress['perNode']): WorkflowRunProgress {
  return {
    workflowRunId: RUN_ID,
    status: 'RUNNING',
    itemsTotal: 100,
    itemsDone: done,
    itemsFailed: 0,
    perNode,
  };
}

describe('WorkflowCanvasComponent (@foblex/flow)', () => {
  async function render() {
    await TestBed.configureTestingModule({
      imports: [WorkflowCanvasComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(WorkflowCanvasComponent);
    fixture.componentRef.setInput('graph', WORKFLOW_GRAPH);
    fixture.componentRef.setInput('nodes', NODE_CATALOG);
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

  it('V3-14: If — вход main и выходы «Да/Нет», Merge — «Вход 1/2»; коннекторы 14×14 с id портов', async () => {
    await TestBed.configureTestingModule({
      imports: [WorkflowCanvasComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(WorkflowCanvasComponent);
    fixture.componentRef.setInput('graph', FLOW_GRAPH);
    fixture.componentRef.setInput('nodes', FLOW_CATALOG);
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;

    const ifNode = nodeEl(root, FLOW_IF);
    const labels = (el: HTMLElement, side: 'in' | 'out') =>
      [...el.querySelectorAll(`[data-testid="port-label-${side}"]`)].map((n) =>
        n.textContent?.trim(),
      );
    expect(labels(ifNode, 'in')).toEqual(['Основной']);
    expect(labels(ifNode, 'out')).toEqual(['Да', 'Нет']);
    const merge = nodeEl(root, FLOW_MERGE);
    expect(labels(merge, 'in')).toEqual(['Вход 1', 'Вход 2']);
    expect(labels(merge, 'out')).toEqual(['Основной']);

    const connectorIds = [...ifNode.querySelectorAll('.els-connector')].map((c) =>
      c.getAttribute('data-port'),
    );
    expect(connectorIds).toEqual(['main', 'true', 'false']);
    for (const connector of ifNode.querySelectorAll<HTMLElement>('.els-connector')) {
      const style = getComputedStyle(connector);
      expect([style.width, style.height]).toEqual(['14px', '14px']);
    }
    // До запуска бейджей нет, после — живые счётчики по портам (неактивный порт — 0)
    expect(root.querySelector('[data-testid="port-badge"]')).toBeNull();
    fixture.componentRef.setInput('portCounts', {
      ...FLOW_PORT_COUNTS,
      [FLOW_IF]: { true: 2, false: 0 },
    });
    await fixture.whenStable();
    const badges = [...ifNode.querySelectorAll('[data-testid="port-badge"]')].map((b) => [
      b.getAttribute('data-port'),
      b.textContent?.trim(),
    ]);
    expect(badges).toEqual([
      ['true', '2'],
      ['false', '0'],
    ]);
  });

  it('parseConnectorId разбирает id коннектора с портом', () => {
    expect(parseConnectorId(`out:${FLOW_IF}:false`, 'out')).toEqual({
      nodeId: FLOW_IF,
      port: 'false',
    });
    expect(parseConnectorId(`in:${FLOW_MERGE}:1`, 'in')).toEqual({ nodeId: FLOW_MERGE, port: '1' });
    expect(parseConnectorId(`in:${FLOW_MERGE}`, 'in')).toBeNull();
    expect(parseConnectorId(`out:${FLOW_IF}:true`, 'in')).toBeNull();
  });
});
