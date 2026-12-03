/** Состояние секции галереи `/lab`. */
export type LabState = 'populated' | 'empty' | 'loading' | 'error';
export const LAB_STATES: readonly LabState[] = ['populated', 'empty', 'loading', 'error'];

/**
 * Секция галереи: компонент, тикет, в котором он появился/менялся, и поддерживаемые состояния.
 * `source: 'api'` — состояния задаёт сценарий mock-API (`MockBackend.scenario`),
 * `source: 'inputs'` — состояние задаётся входами компонента.
 */
export interface LabSection {
  id: string;
  ticket: string;
  source: 'inputs' | 'api';
  states: readonly LabState[];
}

/** Реестр секций; каждый тикет V3 добавляет свои (ExecutionData viewer — V3-03, узлы V3 — V3-04…). */
export const LAB_SECTIONS: readonly LabSection[] = [
  { id: 'top-bar', ticket: 'V3-01', source: 'inputs', states: LAB_STATES },
  { id: 'workflow-tree', ticket: 'V3-07', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'workflow-canvas', ticket: 'V3-07', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'node-config-form', ticket: 'V3-01', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'run-step-log', ticket: 'V3-01', source: 'api', states: LAB_STATES },
  { id: 'chat-panel', ticket: 'V3-01', source: 'api', states: LAB_STATES },
  { id: 'local-providers', ticket: 'V3-01', source: 'api', states: LAB_STATES },
  { id: 'similar-experience', ticket: 'V3-01', source: 'api', states: LAB_STATES },
  { id: 'user-input-card', ticket: 'V3-01', source: 'inputs', states: ['populated'] },
  {
    id: 'execution-data-viewer',
    ticket: 'V3-03',
    source: 'inputs',
    states: ['populated', 'empty'],
  },
  { id: 'node-cards-v3', ticket: 'V3-04', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'tenant-status', ticket: 'V3-05', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'api-v3-probe', ticket: 'V3-06', source: 'api', states: LAB_STATES },
  { id: 'agent-worktree-v3', ticket: 'V3-08', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'phone-console', ticket: 'V3-11a', source: 'api', states: LAB_STATES },
  { id: 'workflow-graph-drawer', ticket: 'V3-10', source: 'api', states: LAB_STATES },
  { id: 'chat-interactive-cards', ticket: 'V3-11', source: 'api', states: LAB_STATES },
  { id: 'queue-mode-status', ticket: 'V3-12', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'dag-step-inspector', ticket: 'V3-13', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'flow-branch-merge', ticket: 'V3-14', source: 'inputs', states: ['populated', 'empty'] },
  {
    id: 'graph-triggers-webhook',
    ticket: 'V3-15',
    source: 'inputs',
    states: ['populated', 'empty'],
  },
  { id: 'quickjs-sandbox', ticket: 'V3-16', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'token-budgets', ticket: 'V3-17', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'phone-screens', ticket: 'V3-11a', source: 'inputs', states: ['populated', 'empty'] },
  { id: 'chat-streaming', ticket: 'V3-18', source: 'api', states: ['populated', 'empty'] },
  { id: 'console-composer', ticket: 'V3-11b', source: 'api', states: ['populated', 'empty'] },
  { id: 'subagent-instructions', ticket: 'V3-19', source: 'api', states: LAB_STATES },
  { id: 'cli-orchestrators', ticket: 'V3-11c', source: 'api', states: ['populated', 'empty'] },
];

export function labSectionKey(id: string): string {
  return `LAB.SECTION.${id.toUpperCase().replace(/-/g, '_')}`;
}

export function parseLabState(value: string | null): LabState {
  return LAB_STATES.find((s) => s === value) ?? 'populated';
}

/**
 * Состояние, в котором секция реально отрисуется: неподдерживаемое → `populated`.
 * Без mock-API (`pnpm dev`) у API-секций есть только живые данные.
 */
export function effectiveLabState(
  section: LabSection,
  state: LabState,
  hasMock: boolean,
): LabState {
  if (section.source === 'api' && !hasMock) return 'populated';
  return section.states.includes(state) ? state : 'populated';
}
