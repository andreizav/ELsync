import { describe, expect, it } from 'vitest';
import {
  CreateFolderRequestSchema,
  CreateRoutineRequestSchema,
  FolderTreeNodeSchema,
  RoutineExportSchema,
  RoutineGraphSchema,
  RoutineImportRequestSchema,
  RoutineSchema,
  TriggerSpecSchema,
  UpdateRoutineRequestSchema,
  type RoutineGraph,
} from './routine.js';

const SRC = '01937a5e-0001-7000-8000-000000000001';
const BW = '01937a5e-0002-7000-8000-000000000002';
const DST = '01937a5e-0003-7000-8000-000000000003';
const TRIGGER = '01937a5e-0004-7000-8000-000000000004';

function node(id: string, elementKey: string, x: number) {
  return {
    id,
    elementKey,
    elementVersion: '1.0.0',
    label: elementKey,
    config: {},
    status: 'DEMO' as const,
    approved: false,
    position: { x, y: 0 },
  };
}

const graph = {
  schemaVersion: 1,
  nodes: [
    node(SRC, 'gdrive.folder.source', 0),
    node(BW, 'image.grayscale', 200),
    node(DST, 'gdrive.folder.receiver', 400),
  ],
  edges: [
    { id: '01937a5e-0005-7000-8000-000000000005', from: SRC, to: BW },
    { id: '01937a5e-0006-7000-8000-000000000006', from: BW, to: DST },
  ],
  triggers: [
    {
      id: TRIGGER,
      type: 'DRIVE_CHANGES',
      enabled: true,
      sourceNodeId: SRC,
      config: { pollSec: 60 },
    },
  ],
};

describe('RoutineGraphSchema', () => {
  it('принимает граф Сценария 1 и подставляет contextMode = result_only', () => {
    const parsed: RoutineGraph = RoutineGraphSchema.parse(graph);
    expect(parsed.nodes.map((n) => n.contextMode)).toEqual([
      'result_only',
      'result_only',
      'result_only',
    ]);
  });

  it('сохраняет явный contextMode = full_history', () => {
    const parsed = RoutineGraphSchema.parse({
      ...graph,
      nodes: [{ ...graph.nodes[0], contextMode: 'full_history' }, ...graph.nodes.slice(1)],
    });
    expect(parsed.nodes[0]?.contextMode).toBe('full_history');
  });

  it.each([
    [
      'неизвестный contextMode',
      { ...graph, nodes: [{ ...graph.nodes[0], contextMode: 'all' }, ...graph.nodes.slice(1)] },
    ],
    ['повтор id узла', { ...graph, nodes: [...graph.nodes, node(SRC, 'ui.notify.receiver', 600)] }],
    [
      'ребро в неизвестный узел',
      {
        ...graph,
        edges: [
          {
            id: '01937a5e-0007-7000-8000-000000000007',
            from: SRC,
            to: '01937a5e-0999-7000-8000-000000000999',
          },
        ],
      },
    ],
    [
      'петля на себя',
      { ...graph, edges: [{ id: '01937a5e-0007-7000-8000-000000000007', from: SRC, to: SRC }] },
    ],
    [
      'триггер на неизвестный узел',
      {
        ...graph,
        triggers: [{ ...graph.triggers[0], sourceNodeId: '01937a5e-0999-7000-8000-000000000999' }],
      },
    ],
    ['schemaVersion 2', { ...graph, schemaVersion: 2 }],
    [
      'элемент без точки в ключе',
      {
        ...graph,
        nodes: [{ ...graph.nodes[0], elementKey: 'grayscale' }, ...graph.nodes.slice(1)],
      },
    ],
  ])('отклоняет: %s', (_name, input) => {
    expect(RoutineGraphSchema.safeParse(input).success).toBe(false);
  });
});

describe('TriggerSpecSchema', () => {
  it.each([
    { id: TRIGGER, type: 'MANUAL', enabled: true },
    {
      id: TRIGGER,
      type: 'CRON',
      enabled: true,
      config: { expr: '0 9 * * *', tz: 'Europe/Moscow' },
    },
    {
      id: TRIGGER,
      type: 'FILE_WATCH',
      enabled: true,
      sourceNodeId: SRC,
      config: { debounceMs: 5000 },
    },
    { id: TRIGGER, type: 'DRIVE_CHANGES', enabled: false, sourceNodeId: SRC, config: {} },
    { id: TRIGGER, type: 'CALENDAR', enabled: false, config: { anything: true } },
  ])('принимает $type', (input) => {
    expect(TriggerSpecSchema.safeParse(input).success).toBe(true);
  });

  it.each([
    ['CRON без tz', { id: TRIGGER, type: 'CRON', enabled: true, config: { expr: '* * * * *' } }],
    ['FILE_WATCH без источника', { id: TRIGGER, type: 'FILE_WATCH', enabled: true, config: {} }],
    [
      'DRIVE_CHANGES pollSec < 15',
      {
        id: TRIGGER,
        type: 'DRIVE_CHANGES',
        enabled: true,
        sourceNodeId: SRC,
        config: { pollSec: 1 },
      },
    ],
    ['неизвестный тип', { id: TRIGGER, type: 'WEBHOOK', enabled: true, config: {} }],
  ])('отклоняет: %s', (_name, input) => {
    expect(TriggerSpecSchema.safeParse(input).success).toBe(false);
  });
});

describe('RoutineSchema / RoutineExportSchema', () => {
  const routine = {
    id: '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
    tenantId: 'local',
    folderId: '1b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
    slug: 'bw-photos',
    name: 'Ч/б фото',
    status: 'DRAFT',
    executionMode: 'auto',
    concurrency: 1,
    priority: 0,
  };

  it('принимает рутину и экспорт без секретов', () => {
    expect(RoutineSchema.safeParse(routine).success).toBe(true);
    const exported = {
      format: 'elsync.routine',
      formatVersion: 1,
      exportedAt: '2026-11-29T10:00:00Z',
      routine: {
        name: routine.name,
        slug: routine.slug,
        executionMode: 'auto',
        concurrency: 1,
        priority: 0,
      },
      graph,
      elements: [{ key: 'image.grayscale', version: '1.0.0' }],
    };
    expect(RoutineExportSchema.safeParse(exported).success).toBe(true);
    expect(
      RoutineExportSchema.safeParse({
        ...exported,
        routine: { ...exported.routine, id: routine.id },
      }).success,
    ).toBe(false);
  });

  it.each([
    ['slug с пробелом', { slug: 'bw photos' }],
    ['slug с кириллицей', { slug: 'чб' }],
    ['priority вне ±2', { priority: 5 }],
    ['concurrency 0', { concurrency: 0 }],
    ['executionMode неизвестный', { executionMode: 'manual' }],
  ])('отклоняет: %s', (_name, overrides) => {
    expect(RoutineSchema.safeParse({ ...routine, ...overrides }).success).toBe(false);
  });

  it('валидирует REST DTO папок, рутин, дерева и импорта (T04)', () => {
    const folderId = '1b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
    expect(CreateFolderRequestSchema.parse({ name: '  Фото  ' })).toEqual({ name: 'Фото' });
    expect(CreateFolderRequestSchema.safeParse({ name: '   ' }).success).toBe(false);

    const created = CreateRoutineRequestSchema.parse({ folderId, name: 'Новая рутина' });
    expect(created).toMatchObject({ executionMode: 'auto', concurrency: 1, priority: 0 });
    expect(UpdateRoutineRequestSchema.safeParse({}).success).toBe(false);

    const tree = FolderTreeNodeSchema.parse({
      id: folderId,
      parentId: null,
      name: 'Входящие',
      sortOrder: 0,
      routines: [
        {
          id: routine.id,
          name: routine.name,
          slug: routine.slug,
          status: 'PUBLISHED',
          lastRun: null,
        },
      ],
      children: [],
    });
    expect(tree.routines).toHaveLength(1);

    const exported = {
      format: 'elsync.routine' as const,
      formatVersion: 1 as const,
      exportedAt: '2026-11-29T10:00:00Z',
      routine: {
        name: routine.name,
        slug: routine.slug,
        executionMode: 'auto' as const,
        concurrency: 1,
        priority: 0,
      },
      graph,
      elements: [{ key: 'image.grayscale', version: '1.0.0' }],
    };
    expect(RoutineImportRequestSchema.safeParse({ folderId, bundle: exported }).success).toBe(true);
  });
});
