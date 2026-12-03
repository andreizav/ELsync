import {
  ElementCatalogItemSchema,
  FLOW_IF_INPUT_PORTS,
  FLOW_IF_OUTPUT_PORTS,
  FLOW_MERGE_INPUT_PORTS,
  FLOW_MERGE_OUTPUT_PORTS,
  WorkflowGraphSchema,
  nodeCatalogItemFromElement,
  type NodeCatalogItem,
  type NodePort,
  type WorkflowGraph,
} from '@elsync/shared';
import { NODE_CATALOG } from './fixtures';

/**
 * V3-14: граф с ветвлением и слиянием — Drive → If (крупный файл?) → Ч/б | LLM → Merge → Drive.
 * Порты If `true/false`, Merge `0/1` — точно как в манифестах `flow.*.action`.
 */
export const FLOW_TRIGGER = '01937a5e-f001-7000-8000-00000000f001';
export const FLOW_IF = '01937a5e-f002-7000-8000-00000000f002';
export const FLOW_BW = '01937a5e-f003-7000-8000-00000000f003';
export const FLOW_LLM = '01937a5e-f004-7000-8000-00000000f004';
export const FLOW_MERGE = '01937a5e-f005-7000-8000-00000000f005';
export const FLOW_DST = '01937a5e-f006-7000-8000-00000000f006';

function flowCatalogItem(
  key: string,
  name: string,
  inputPorts: readonly NodePort[],
  outputPorts: readonly NodePort[],
): NodeCatalogItem {
  return nodeCatalogItemFromElement(
    ElementCatalogItemSchema.parse({
      manifest: {
        key,
        version: '1.0.0',
        kind: 'MANIPULATOR',
        name: { ru: name, en: name },
        description: { ru: name, en: name },
        inputKinds: ['image', 'text', 'json'],
        outputKinds: ['image', 'text', 'json'],
        configSchema: { type: 'object', properties: {} },
        inputPorts,
        outputPorts,
      },
      status: 'PUBLISHED',
      origin: 'BUILTIN',
    }),
  );
}

export const FLOW_CATALOG: NodeCatalogItem[] = [
  ...NODE_CATALOG,
  flowCatalogItem('flow.if.action', 'Условие (If)', FLOW_IF_INPUT_PORTS, FLOW_IF_OUTPUT_PORTS),
  flowCatalogItem(
    'flow.merge.action',
    'Слияние (Merge)',
    FLOW_MERGE_INPUT_PORTS,
    FLOW_MERGE_OUTPUT_PORTS,
  ),
];

function node(id: string, nodeType: string, label: string, x: number, y: number) {
  return {
    id,
    nodeType,
    nodeVersion: '1.0.0',
    label,
    config: {},
    contextMode: 'result_only' as const,
    status: 'DRAFT' as const,
    approved: false,
    position: { x, y },
  };
}

export const FLOW_GRAPH: WorkflowGraph = WorkflowGraphSchema.parse({
  schemaVersion: 2,
  nodes: [
    node(FLOW_TRIGGER, 'gdrive.folder.trigger', 'GDrive: Входящие', 0, 120),
    node(FLOW_IF, 'flow.if.action', 'Фото > 1 МБ?', 300, 120),
    node(FLOW_BW, 'image.grayscale.action', 'Ч/б (sharp)', 600, 0),
    node(FLOW_LLM, 'llm.transform.action', 'Подпись (LLM)', 600, 240),
    node(FLOW_MERGE, 'flow.merge.action', 'Слияние', 900, 120),
    node(FLOW_DST, 'gdrive.folder.destination', 'GDrive: Готово', 1200, 120),
  ],
  edges: [
    { id: '01937a5e-f101-7000-8000-00000000f101', from: FLOW_TRIGGER, to: FLOW_IF },
    {
      id: '01937a5e-f102-7000-8000-00000000f102',
      from: FLOW_IF,
      fromPort: 'true',
      to: FLOW_BW,
    },
    {
      id: '01937a5e-f103-7000-8000-00000000f103',
      from: FLOW_IF,
      fromPort: 'false',
      to: FLOW_LLM,
    },
    { id: '01937a5e-f104-7000-8000-00000000f104', from: FLOW_BW, to: FLOW_MERGE, toPort: '0' },
    { id: '01937a5e-f105-7000-8000-00000000f105', from: FLOW_LLM, to: FLOW_MERGE, toPort: '1' },
    { id: '01937a5e-f106-7000-8000-00000000f106', from: FLOW_MERGE, to: FLOW_DST },
  ],
});

/** Живые бейджи веток после 12 items: 9 → «Да», 3 → «Нет», Merge собрал все 12. */
export const FLOW_PORT_COUNTS: Record<string, Record<string, number>> = {
  [FLOW_TRIGGER]: { main: 12 },
  [FLOW_IF]: { true: 9, false: 3 },
  [FLOW_BW]: { main: 9 },
  [FLOW_LLM]: { main: 3 },
  [FLOW_MERGE]: { main: 12 },
};
