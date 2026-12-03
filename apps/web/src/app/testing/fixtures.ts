import {
  ElementCatalogItemSchema,
  FolderTreeNodeSchema,
  migrateGraphV1toV2,
  nodeCatalogItemFromElement,
  RoutineDetailSchema,
  workflowDetailFromRoutine,
  type ElementCatalogItem,
  type FolderTreeNode,
  type NodeCatalogItem,
  type RoutineDetail,
  type RoutineGraph,
  type WorkflowDetail,
  type WorkflowGraph,
} from '@elsync/shared';

/** Граф Сценария 1 (§16 T10): Drive → ч/б → Drive; манипулятор — DEMO (правка в worktree). */
export const ROUTINE_ID = '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
export const WORKFLOW_ID = ROUTINE_ID;
export const FOLDER_ID = '00000000-0000-4000-8000-000000000003';
export const NODE_SOURCE = '01937a5e-0001-7000-8000-000000000001';
export const NODE_BW = '01937a5e-0002-7000-8000-000000000002';
export const NODE_RECEIVER = '01937a5e-0003-7000-8000-000000000003';
export const RUN_ID = '01937a5e-8f00-7c3a-9b1e-2d4c6e8f0a1b';
const TS = '2026-11-29T10:00:00.000Z';

function node(
  id: string,
  elementKey: string,
  label: string,
  status: 'DEMO' | 'PUBLISHED',
  x: number,
): RoutineGraph['nodes'][number] {
  return {
    id,
    elementKey,
    elementVersion: '1.0.0',
    label,
    config: {},
    contextMode: 'result_only',
    status,
    approved: status === 'PUBLISHED',
    position: { x, y: 80 },
  };
}

export const SCENARIO_GRAPH: RoutineGraph = {
  schemaVersion: 1,
  nodes: [
    node(NODE_SOURCE, 'gdrive.folder.source', 'GDrive: Фото', 'PUBLISHED', 40),
    node(NODE_BW, 'image.grayscale', 'Ч/б (sharp)', 'DEMO', 340),
    node(NODE_RECEIVER, 'gdrive.folder.receiver', 'GDrive: Фото ЧБ', 'PUBLISHED', 640),
  ],
  edges: [
    { id: '01937a5e-0005-7000-8000-000000000005', from: NODE_SOURCE, to: NODE_BW },
    { id: '01937a5e-0006-7000-8000-000000000006', from: NODE_BW, to: NODE_RECEIVER },
  ],
  triggers: [],
};

export const WORKFLOW_GRAPH: WorkflowGraph = migrateGraphV1toV2(SCENARIO_GRAPH);

export const ROUTINE_DETAIL: RoutineDetail = RoutineDetailSchema.parse({
  routine: {
    id: ROUTINE_ID,
    tenantId: 'owner',
    folderId: FOLDER_ID,
    slug: 'bw-photos',
    name: 'Ч/б фото',
    status: 'DEMO',
    executionMode: 'auto',
    concurrency: 1,
    priority: 0,
  },
  draftVersion: {
    id: '01937a5e-0009-7000-8000-000000000009',
    routineId: ROUTINE_ID,
    version: 2,
    status: 'DEMO',
    graph: SCENARIO_GRAPH,
    gitBranch: 'feat/workflow-bw-photos',
    gitCommit: null,
    createdBy: 'agent',
    createdAt: TS,
  },
  publishedVersion: null,
});

export const WORKFLOW_DETAIL: WorkflowDetail = workflowDetailFromRoutine(ROUTINE_DETAIL);

const rootWorkflows = [
  {
    id: WORKFLOW_ID,
    name: 'Ч/б фото',
    slug: 'bw-photos',
    status: 'DEMO',
    enabled: true,
    lastRun: null,
  },
  {
    id: '0c0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
    name: 'Архив',
    slug: 'archive',
    status: 'PUBLISHED',
    enabled: true,
    lastRun: null,
  },
];

const childWorkflows = [
  {
    id: '0e0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
    name: 'Черновик OCR',
    slug: 'ocr-draft',
    status: 'DRAFT',
    enabled: true,
    lastRun: null,
  },
];

export const FOLDER_TREE: FolderTreeNode[] = [
  FolderTreeNodeSchema.parse({
    id: FOLDER_ID,
    parentId: null,
    name: 'Фото',
    sortOrder: 0,
    routines: rootWorkflows,
    workflows: rootWorkflows,
    children: [
      {
        id: '0d0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
        parentId: FOLDER_ID,
        name: 'Документы',
        sortOrder: 1,
        routines: childWorkflows,
        workflows: childWorkflows,
        children: [],
      },
    ],
  }),
];

function catalogItem(
  key: string,
  kind: 'SOURCE' | 'MANIPULATOR' | 'RECEIVER',
  name: string,
): ElementCatalogItem {
  return ElementCatalogItemSchema.parse({
    manifest: {
      key,
      version: '1.0.0',
      kind,
      name: { ru: name, en: name },
      description: { ru: name, en: name },
      inputKinds: kind === 'SOURCE' ? [] : ['image'],
      outputKinds: kind === 'RECEIVER' ? [] : ['image'],
      configSchema: { type: 'object', properties: {} },
    },
    status: 'PUBLISHED',
    origin: 'BUILTIN',
  });
}

export const CATALOG: ElementCatalogItem[] = [
  catalogItem('gdrive.folder.source', 'SOURCE', 'Папка Google Drive'),
  catalogItem('image.grayscale', 'MANIPULATOR', 'Ч/б изображение'),
  catalogItem('gdrive.folder.receiver', 'RECEIVER', 'Папка Google Drive'),
];

export const NODE_CATALOG: NodeCatalogItem[] = CATALOG.map(nodeCatalogItemFromElement);
