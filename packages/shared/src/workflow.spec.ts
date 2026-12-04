import { describe, expect, it } from 'vitest';
import { RoutineExportSchema, RoutineGraphSchema, type RoutineGraph } from './routine.js';
import {
  DeleteFolderQuerySchema,
  ResetProjectResponseSchema,
  WorkflowGraphSchema,
  WorkflowSchema,
  GraphDowngradeError,
  findWorkflowGraphIssues,
  migrateGraphV1toV2,
  migrateGraphV2toV1,
  parseWorkflowImport,
  type WorkflowGraph,
} from './workflow.js';

const N_SRC = '01937a5e-0001-7000-8000-000000000001';
const N_BW = '01937a5e-0002-7000-8000-000000000002';
const N_DST = '01937a5e-0003-7000-8000-000000000003';
const N_IF = '01937a5e-0004-7000-8000-000000000004';
const E1 = '01937a5e-0005-7000-8000-000000000005';
const E2 = '01937a5e-0006-7000-8000-000000000006';
const E3 = '01937a5e-0007-7000-8000-000000000007';
const T1 = '01937a5e-0008-7000-8000-000000000008';
const T2 = '01937a5e-0009-7000-8000-000000000009';

function v1Node(id: string, elementKey: string, x: number) {
  return {
    id,
    elementKey,
    elementVersion: '1.0.0',
    label: elementKey,
    config: { path: '/x' },
    contextMode: 'result_only' as const,
    status: 'PUBLISHED' as const,
    approved: true,
    position: { x, y: 0 },
  };
}

const V1: RoutineGraph = RoutineGraphSchema.parse({
  schemaVersion: 1,
  nodes: [
    v1Node(N_SRC, 'gdrive.folder.source', 0),
    v1Node(N_BW, 'image.grayscale', 300),
    { ...v1Node(N_DST, 'gdrive.folder.receiver', 600), preserveIncomingKind: false },
  ],
  edges: [
    { id: E1, from: N_SRC, to: N_BW },
    { id: E2, from: N_BW, to: N_DST },
  ],
  triggers: [
    { id: T1, type: 'MANUAL', enabled: true, config: {} },
    {
      id: T2,
      type: 'DRIVE_CHANGES',
      enabled: false,
      sourceNodeId: N_SRC,
      config: { pollSec: 120 },
    },
  ],
});

function v2Node(id: string, nodeType: string) {
  return {
    id,
    nodeType,
    nodeVersion: '1.0.0',
    label: nodeType,
    config: {},
    status: 'DRAFT',
    approved: false,
    position: { x: 0, y: 0 },
  };
}

describe('migrateGraphV1toV2', () => {
  it('SOURCE + TriggerSpec → TRIGGER с activation; ключи и порты V3', () => {
    const v2 = migrateGraphV1toV2(V1);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.nodes.map((n) => n.nodeType)).toEqual([
      'gdrive.folder.trigger',
      'image.grayscale.action',
      'gdrive.folder.destination',
    ]);
    expect(v2.nodes[0]).toMatchObject({
      activation: { mode: 'poll', pollSec: 120 },
      disabled: true,
      config: { path: '/x' },
    });
    expect(v2.nodes[1]?.activation).toBeUndefined();
    expect(v2.nodes[2]?.preserveIncomingKind).toBe(false);
    expect(v2.edges).toEqual([
      { id: E1, from: N_SRC, fromPort: 'main', to: N_BW, toPort: 'main' },
      { id: E2, from: N_BW, fromPort: 'main', to: N_DST, toPort: 'main' },
    ]);
    expect(findWorkflowGraphIssues(v2, { strict: true })).toEqual([]);
  });

  it('идемпотентна: v2 возвращается как есть', () => {
    const v2 = migrateGraphV1toV2(V1);
    expect(migrateGraphV1toV2(v2)).toEqual(v2);
  });

  it('CRON без sourceNodeId → schedule у первого триггера; лишние — предупреждение', () => {
    const warnings: string[] = [];
    const graph = RoutineGraphSchema.parse({
      ...V1,
      triggers: [
        { id: T1, type: 'CRON', enabled: true, config: { expr: '0 * * * *', tz: 'UTC' } },
        { id: T2, type: 'FILE_WATCH', enabled: true, sourceNodeId: N_SRC, config: {} },
      ],
    });
    const v2 = migrateGraphV1toV2(graph, { onWarning: (w) => warnings.push(w) });
    expect(v2.nodes[0]?.activation).toEqual({ mode: 'schedule', cron: '0 * * * *', tz: 'UTC' });
    expect(v2.nodes[0]?.disabled).toBeUndefined();
    expect(warnings).toHaveLength(1);
  });

  it('вид узла из каталога важнее эвристики', () => {
    const graph = RoutineGraphSchema.parse({
      schemaVersion: 1,
      nodes: [v1Node(N_SRC, 'telegram.bot', 0)],
      edges: [],
      triggers: [],
    });
    const v2 = migrateGraphV1toV2(graph, { elementKind: () => 'SOURCE' });
    expect(v2.nodes[0]?.nodeType).toBe('telegram.bot.trigger');
  });
});

describe('WorkflowGraph v2 и проверка DAG', () => {
  const graph = (edges: WorkflowGraph['edges'], extra: object[] = []): WorkflowGraph =>
    WorkflowGraphSchema.parse({
      schemaVersion: 2,
      nodes: [
        {
          ...v2Node(N_SRC, 'webhook.http.trigger'),
          activation: { mode: 'webhook', method: 'POST', path: 'in' },
        },
        v2Node(N_IF, 'flow.if.action'),
        v2Node(N_BW, 'llm.transform.action'),
        v2Node(N_DST, 'ui.notify.delivery'),
        ...extra,
      ],
      edges,
    });

  it('ветвление по портам true/false валидно', () => {
    const g = graph([
      { id: E1, from: N_SRC, fromPort: 'main', to: N_IF, toPort: 'main' },
      { id: E2, from: N_IF, fromPort: 'true', to: N_BW, toPort: 'main' },
      { id: E3, from: N_IF, fromPort: 'false', to: N_DST, toPort: 'main' },
    ]);
    const ports = (t: string) =>
      t === 'flow.if.action'
        ? { inputs: ['main'], outputs: ['true', 'false'] }
        : { inputs: ['main'], outputs: ['main'] };
    expect(findWorkflowGraphIssues(g, { ports, strict: true })).toEqual([]);
  });

  it('находит цикл, вход в TRIGGER, выход из DESTINATION и неизвестный порт', () => {
    const g = graph([
      { id: E1, from: N_IF, fromPort: 'main', to: N_BW, toPort: 'main' },
      { id: E2, from: N_BW, fromPort: 'main', to: N_IF, toPort: 'main' },
      { id: E3, from: N_DST, fromPort: 'main', to: N_SRC, toPort: 'main' },
    ]);
    const codes = findWorkflowGraphIssues(g, {
      ports: () => ({ inputs: ['main'], outputs: ['true'] }),
    }).map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'GRAPH_CYCLE',
        'TRIGGER_HAS_INPUT',
        'DESTINATION_HAS_OUTPUT',
        'UNKNOWN_PORT',
      ]),
    );
  });

  it('activation не у TRIGGER и граф без TRIGGER в strict', () => {
    const g = WorkflowGraphSchema.parse({
      schemaVersion: 2,
      nodes: [{ ...v2Node(N_BW, 'llm.transform.action'), activation: { mode: 'manual' } }],
      edges: [],
    });
    expect(findWorkflowGraphIssues(g, { strict: true }).map((i) => i.code)).toEqual([
      'ACTIVATION_NOT_TRIGGER',
      'NO_TRIGGER',
    ]);
    expect(findWorkflowGraphIssues(g).map((i) => i.code)).toEqual(['ACTIVATION_NOT_TRIGGER']);
  });

  it('структура: повтор связи и ребро к неизвестному узлу', () => {
    const dup = { id: E1, from: N_SRC, to: N_IF };
    expect(
      WorkflowGraphSchema.safeParse({
        schemaVersion: 2,
        nodes: [v2Node(N_SRC, 'webhook.http.trigger'), v2Node(N_IF, 'flow.if.action')],
        edges: [dup, { ...dup, id: E2 }, { id: E3, from: N_IF, to: N_DST }],
      }).error?.issues.map((i) => i.message),
    ).toEqual([
      expect.stringContaining('повторяющаяся связь'),
      expect.stringContaining('неизвестный узел'),
    ]);
  });

  it('Workflow: namespace и enabled обязательны', () => {
    expect(
      WorkflowSchema.safeParse({
        id: N_SRC,
        tenantId: 'owner',
        folderId: N_BW,
        slug: 'bw',
        name: 'Ч/б',
        status: 'DRAFT',
        executionMode: 'auto',
        concurrency: 1,
        priority: 0,
      }).success,
    ).toBe(false);
  });
});

describe('импорт сценария', () => {
  const v1Export = RoutineExportSchema.parse({
    format: 'elsync.routine',
    formatVersion: 1,
    exportedAt: '2026-11-29T10:00:00.000Z',
    routine: {
      name: 'Ч/б фото',
      slug: 'bw-photos',
      executionMode: 'auto',
      concurrency: 1,
      priority: 0,
    },
    graph: V1,
    elements: [
      { key: 'gdrive.folder.source', version: '1.0.0' },
      { key: 'image.grayscale', version: '1.0.0' },
      { key: 'gdrive.folder.receiver', version: '1.0.0' },
    ],
  });

  it('elsync.routine v1 → elsync.workflow v2', () => {
    const bundle = parseWorkflowImport(JSON.parse(JSON.stringify(v1Export)));
    expect(bundle).toMatchObject({
      format: 'elsync.workflow',
      formatVersion: 2,
      workflow: { name: 'Ч/б фото', slug: 'bw-photos' },
      nodes: [
        { key: 'gdrive.folder.trigger', version: '1.0.0' },
        { key: 'image.grayscale.action', version: '1.0.0' },
        { key: 'gdrive.folder.destination', version: '1.0.0' },
      ],
    });
    expect(bundle.graph.schemaVersion).toBe(2);
  });

  it('elsync.workflow v2 проходит как есть; мусор — ошибка', () => {
    const v2 = parseWorkflowImport(v1Export);
    expect(parseWorkflowImport(JSON.parse(JSON.stringify(v2)))).toEqual(v2);
    expect(() => parseWorkflowImport({ format: 'other' })).toThrow();
    expect(() => parseWorkflowImport(null)).toThrow();
  });
});

describe('migrateGraphV2toV1 (V3-06, запись через REST V3 до V3-13)', () => {
  it('v1 → v2 → v1: ключи V3, ручной триггер и id триггера сохраняются, порты main опускаются', () => {
    const back = migrateGraphV2toV1(migrateGraphV1toV2(V1), V1);
    expect(back.schemaVersion).toBe(1);
    expect(back.nodes.map((n) => n.elementKey)).toEqual([
      'gdrive.folder.trigger',
      'image.grayscale.action',
      'gdrive.folder.destination',
    ]);
    expect(back.edges).toEqual(V1.edges);
    expect(back.triggers).toEqual(V1.triggers);
    // Повторная миграция v1 → v2 даёт тот же граф (идемпотентно).
    expect(migrateGraphV1toV2(back)).toEqual(migrateGraphV1toV2(V1));
  });

  it('без previous: id триггера = id узла; schedule → CRON; webhook — GraphDowngradeError', () => {
    const v2 = WorkflowGraphSchema.parse({
      schemaVersion: 2,
      nodes: [
        {
          ...v2Node(N_SRC, 'local.folder.trigger'),
          activation: { mode: 'schedule', cron: '0 * * * *', tz: 'UTC' },
        },
      ],
      edges: [],
    });
    expect(migrateGraphV2toV1(v2).triggers).toEqual([
      {
        id: N_SRC,
        type: 'CRON',
        enabled: true,
        sourceNodeId: N_SRC,
        config: { expr: '0 * * * *', tz: 'UTC' },
      },
    ]);
    const hook = WorkflowGraphSchema.parse({
      ...v2,
      nodes: [
        {
          ...v2Node(N_SRC, 'webhook.http.trigger'),
          activation: { mode: 'webhook', method: 'POST', path: 'x' },
        },
      ],
    });
    expect(() => migrateGraphV2toV1(hook)).toThrow(GraphDowngradeError);
  });
});

describe('DeleteFolderQuerySchema и ResetProjectResponseSchema', () => {
  it('cascade по умолчанию false, строки true/false/1/0 приводятся, мусор отклоняется', () => {
    expect(DeleteFolderQuerySchema.parse({})).toEqual({ cascade: false });
    expect(DeleteFolderQuerySchema.parse({ cascade: 'true' })).toEqual({ cascade: true });
    expect(DeleteFolderQuerySchema.parse({ cascade: '1' })).toEqual({ cascade: true });
    expect(DeleteFolderQuerySchema.parse({ cascade: 'false' })).toEqual({ cascade: false });
    expect(DeleteFolderQuerySchema.parse({ cascade: '0' })).toEqual({ cascade: false });
    expect(DeleteFolderQuerySchema.parse({ cascade: true })).toEqual({ cascade: true });
    expect(DeleteFolderQuerySchema.safeParse({ cascade: 'yes' }).success).toBe(false);
    expect(DeleteFolderQuerySchema.safeParse({ extra: '1' }).success).toBe(false);
  });

  it('ResetProjectResponseSchema проверяет неотрицательные счётчики', () => {
    expect(
      ResetProjectResponseSchema.parse({
        deletedFolders: 3,
        deletedWorkflows: 5,
        deletedRuns: 12,
      }),
    ).toEqual({ deletedFolders: 3, deletedWorkflows: 5, deletedRuns: 12 });
    expect(
      ResetProjectResponseSchema.safeParse({
        deletedFolders: -1,
        deletedWorkflows: 0,
        deletedRuns: 0,
      }).success,
    ).toBe(false);
  });
});
