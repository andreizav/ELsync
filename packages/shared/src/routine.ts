import { z } from 'zod';
import {
  ElementKeySchema,
  IdSchema,
  IsoDateTimeSchema,
  SemverSchema,
  TenantIdSchema,
  TriggerTypeSchema,
  type TriggerType,
} from './common.js';
import { LifecycleStatusSchema, type LifecycleStatus } from './element.js';
import { ContextModeSchema } from './payload.js';
import { RunStatusSchema, type RunStatus } from './run.js';

export { TriggerTypeSchema, type TriggerType };

export const ExecutionModeSchema = z.enum(['auto', 'step_confirm']);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

/**
 * Идентификаторы: во всех контрактах, REST и WS `nodeId` ≡ `GraphNode.id` ≡ `NodeInstance.nodeKey`
 * (стабилен между версиями); `TriggerSpec.id` ≡ `Trigger.triggerKey`. Суррогатные
 * `NodeInstance.id` / `Trigger.id` наружу не отдаются (§6.1).
 * @deprecated V2 — используйте `GraphNodeV3Schema` (V3, снимается в V3-28).
 */
export const GraphNodeSchema = z.strictObject({
  /** uuid v7, создаётся вместе с узлом и не меняется при правке config/label/позиции. */
  id: IdSchema,
  elementKey: ElementKeySchema,
  elementVersion: SemverSchema,
  label: z.string().min(1).max(200),
  /** Валидируется configSchema элемента (T04). */
  config: z.unknown(),
  contextMode: ContextModeSchema.default('result_only'),
  /** Только RECEIVER, по умолчанию true. */
  preserveIncomingKind: z.boolean().optional(),
  /** DEMO — для новых/изменённых узлов в worktree. */
  status: LifecycleStatusSchema,
  /** Нажата Done на Этапе 2. */
  approved: z.boolean(),
  position: z.strictObject({ x: z.number(), y: z.number() }),
});
/** @deprecated V2 — используйте `GraphNodeV3` (V3, снимается в V3-28). */
export type GraphNode = z.infer<typeof GraphNodeSchema>;

/** @deprecated V2 — используйте `GraphEdgeV3Schema` (V3, снимается в V3-28). */
export const GraphEdgeSchema = z
  .strictObject({
    id: IdSchema,
    from: IdSchema,
    to: IdSchema,
    fromPort: z.string().min(1).optional(),
    toPort: z.string().min(1).optional(),
  })
  .refine((edge) => edge.from !== edge.to, {
    message: 'ребро не может замыкать узел сам на себя',
    path: ['to'],
  });
/** @deprecated V2 — используйте `GraphEdgeV3` (V3, снимается в V3-28). */
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

// ── Триггеры (§5.1) ─────────────────────────────────────────────────

export const CronTriggerConfigSchema = z.strictObject({
  expr: z.string().min(1).max(120),
  tz: z.string().min(1).max(64),
});
export const FileWatchTriggerConfigSchema = z.strictObject({
  debounceMs: z.int().min(0).max(600_000).optional(),
});
export const DriveChangesTriggerConfigSchema = z.strictObject({
  pollSec: z.int().min(15).max(86_400).optional(),
});

const triggerBase = {
  id: IdSchema,
  enabled: z.boolean(),
};

/**
 * Реактивные триггеры берут путь/папку из узла-источника, поэтому `sourceNodeId` у них обязателен.
 * @deprecated V2 — используйте `GraphNodeV3.activation (TriggerActivation)` (V3, снимается в V3-28).
 */
export const TriggerSpecSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...triggerBase,
    type: z.literal('MANUAL'),
    sourceNodeId: IdSchema.optional(),
    config: z.strictObject({}).default({}),
  }),
  z.strictObject({
    ...triggerBase,
    type: z.literal('CRON'),
    sourceNodeId: IdSchema.optional(),
    config: CronTriggerConfigSchema,
  }),
  z.strictObject({
    ...triggerBase,
    type: z.literal('FILE_WATCH'),
    sourceNodeId: IdSchema,
    config: FileWatchTriggerConfigSchema,
  }),
  z.strictObject({
    ...triggerBase,
    type: z.literal('DRIVE_CHANGES'),
    sourceNodeId: IdSchema,
    config: DriveChangesTriggerConfigSchema,
  }),
  // Заглушки интерфейса (Фаза 2+): конфиг не фиксирован.
  z.strictObject({
    ...triggerBase,
    type: z.enum(['CALENDAR', 'EVENT']),
    sourceNodeId: IdSchema.optional(),
    config: z.unknown(),
  }),
]);
/** @deprecated V2 — используйте `TriggerActivation` (V3, снимается в V3-28). */
export type TriggerSpec = z.infer<typeof TriggerSpecSchema>;

/**
 * Граф рутины. Здесь — только структурная целостность (уникальные id, ссылки на существующие узлы);
 * DAG, запрет join, kinds и configSchema проверяет валидатор графа (T04).
 * @deprecated V2 — используйте `WorkflowGraphSchema` (V3, снимается в V3-28).
 */
export const RoutineGraphSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    nodes: z.array(GraphNodeSchema),
    edges: z.array(GraphEdgeSchema),
    triggers: z.array(TriggerSpecSchema),
  })
  .superRefine((graph, ctx) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    const nodeIds = new Set<string>();
    graph.nodes.forEach((node, i) => {
      if (nodeIds.has(node.id)) issue(`повторяющийся id узла ${node.id}`, ['nodes', i, 'id']);
      nodeIds.add(node.id);
    });
    const edgeIds = new Set<string>();
    graph.edges.forEach((edge, i) => {
      if (edgeIds.has(edge.id)) issue(`повторяющийся id ребра ${edge.id}`, ['edges', i, 'id']);
      edgeIds.add(edge.id);
      if (!nodeIds.has(edge.from))
        issue(`ребро ссылается на неизвестный узел ${edge.from}`, ['edges', i, 'from']);
      if (!nodeIds.has(edge.to))
        issue(`ребро ссылается на неизвестный узел ${edge.to}`, ['edges', i, 'to']);
    });
    const triggerIds = new Set<string>();
    graph.triggers.forEach((trigger, i) => {
      if (triggerIds.has(trigger.id))
        issue(`повторяющийся id триггера ${trigger.id}`, ['triggers', i, 'id']);
      triggerIds.add(trigger.id);
      if (trigger.sourceNodeId !== undefined && !nodeIds.has(trigger.sourceNodeId)) {
        issue(`триггер ссылается на неизвестный узел ${trigger.sourceNodeId}`, [
          'triggers',
          i,
          'sourceNodeId',
        ]);
      }
    });
  });
/** @deprecated V2 — используйте `WorkflowGraph` (V3, снимается в V3-28). */
export type RoutineGraph = z.infer<typeof RoutineGraphSchema>;

/** Slug — часть имени ветки (`feat/routine-<slug>`) и пути скилла, поэтому только [a-z0-9-]. */
export const RoutineSlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug: строчные латинские буквы, цифры и одиночные дефисы');

/** @deprecated V2 — используйте `WorkflowSchema` (V3, снимается в V3-28). */
export const RoutineSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  folderId: IdSchema,
  slug: RoutineSlugSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(4000).optional(),
  status: LifecycleStatusSchema,
  executionMode: ExecutionModeSchema,
  concurrency: z.int().min(1).max(64),
  /** Сдвиг приоритета очереди ±2 (§4.1). */
  priority: z.int().min(-2).max(2),
  /** V2 (U02/U03): вкл/выкл триггеров и запусков без архивации; по умолчанию `true`. */
  enabled: z.boolean().optional(),
  draftVersionId: IdSchema.optional(),
  publishedVersionId: IdSchema.optional(),
  worktreeJobId: IdSchema.optional(),
});
/** @deprecated V2 — используйте `Workflow` (V3, снимается в V3-28). */
export type Routine = z.infer<typeof RoutineSchema>;

/**
 * Экспорт рутины (без секретов).
 * @deprecated V2 — используйте `WorkflowExportSchema` (V3, снимается в V3-28).
 */
export const RoutineExportSchema = z.strictObject({
  format: z.literal('elsync.routine'),
  formatVersion: z.literal(1),
  exportedAt: IsoDateTimeSchema,
  routine: RoutineSchema.pick({
    name: true,
    slug: true,
    description: true,
    executionMode: true,
    concurrency: true,
    priority: true,
  }),
  graph: RoutineGraphSchema,
  elements: z.array(z.strictObject({ key: ElementKeySchema, version: SemverSchema })),
});
/** @deprecated V2 — используйте `WorkflowExport` (V3, снимается в V3-28). */
export type RoutineExport = z.infer<typeof RoutineExportSchema>;

// ── Папки и REST DTO рутин (§8.2, T04) ────────────────────────────────

export const FolderSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  parentId: IdSchema.nullable(),
  name: z.string().trim().min(1).max(120),
  sortOrder: z.int(),
});
export type Folder = z.infer<typeof FolderSchema>;

export const FolderRoutineSummarySchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1),
  slug: RoutineSlugSchema,
  status: LifecycleStatusSchema,
  enabled: z.boolean().optional(),
  lastRun: z
    .strictObject({
      id: IdSchema,
      status: RunStatusSchema,
      queuedAt: IsoDateTimeSchema,
      finishedAt: IsoDateTimeSchema.nullable(),
    })
    .nullable(),
});
export type FolderRoutineSummary = z.infer<typeof FolderRoutineSummarySchema>;
export type FolderWorkflowSummary = FolderRoutineSummary;
export const FolderWorkflowSummarySchema = FolderRoutineSummarySchema;

export interface FolderTreeNode {
  id: string;
  parentId: string | null;
  name: string;
  sortOrder: number;
  routines: {
    id: string;
    name: string;
    slug: string;
    status: LifecycleStatus;
    enabled?: boolean;
    lastRun: {
      id: string;
      status: RunStatus;
      queuedAt: string;
      finishedAt: string | null;
    } | null;
  }[];
  workflows?: FolderWorkflowSummary[];
  children: FolderTreeNode[];
}

export const FolderTreeNodeSchema: z.ZodType<FolderTreeNode> = z.lazy(() =>
  z.strictObject({
    id: IdSchema,
    parentId: IdSchema.nullable(),
    name: z.string().min(1),
    sortOrder: z.int(),
    routines: z.array(FolderRoutineSummarySchema),
    workflows: z.array(FolderWorkflowSummarySchema).optional(),
    children: z.array(FolderTreeNodeSchema),
  }),
);

export const CreateFolderRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  parentId: IdSchema.nullable().optional(),
  sortOrder: z.int().optional(),
});
export type CreateFolderRequest = z.infer<typeof CreateFolderRequestSchema>;

export const UpdateFolderRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    parentId: IdSchema.nullable().optional(),
    sortOrder: z.int().optional(),
  })
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), {
    message: 'нужно хотя бы одно поле',
  });
export type UpdateFolderRequest = z.infer<typeof UpdateFolderRequestSchema>;

/** @deprecated V2 — используйте `WorkflowVersionSchema` (V3, снимается в V3-28). */
export const RoutineVersionViewSchema = z.strictObject({
  id: IdSchema,
  routineId: IdSchema,
  version: z.int().positive(),
  status: LifecycleStatusSchema,
  graph: RoutineGraphSchema,
  gitBranch: z.string().nullable(),
  gitCommit: z.string().nullable(),
  createdBy: z.string().min(1),
  createdAt: IsoDateTimeSchema,
});
/** @deprecated V2 — используйте `WorkflowVersion` (V3, снимается в V3-28). */
export type RoutineVersionView = z.infer<typeof RoutineVersionViewSchema>;

/** @deprecated V2 — используйте `WorkflowDetailSchema` (V3, снимается в V3-28). */
export const RoutineDetailSchema = z.strictObject({
  routine: RoutineSchema,
  draftVersion: RoutineVersionViewSchema.nullable(),
  publishedVersion: RoutineVersionViewSchema.nullable(),
});
/** @deprecated V2 — используйте `WorkflowDetail` (V3, снимается в V3-28). */
export type RoutineDetail = z.infer<typeof RoutineDetailSchema>;

export const CreateRoutineRequestSchema = z.strictObject({
  folderId: IdSchema,
  name: z.string().trim().min(1).max(200),
  slug: RoutineSlugSchema.optional(),
  description: z.string().max(4000).optional(),
  executionMode: ExecutionModeSchema.default('auto'),
  concurrency: z.int().min(1).max(64).default(1),
  priority: z.int().min(-2).max(2).default(0),
});
export type CreateRoutineRequest = z.infer<typeof CreateRoutineRequestSchema>;

export const UpdateRoutineRequestSchema = z
  .strictObject({
    folderId: IdSchema.optional(),
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(4000).nullable().optional(),
    executionMode: ExecutionModeSchema.optional(),
    concurrency: z.int().min(1).max(64).optional(),
    priority: z.int().min(-2).max(2).optional(),
    /** Вкл/выкл (U03): `false` останавливает триггеры и запрещает запуск (`409 ROUTINE_DISABLED`). */
    enabled: z.boolean().optional(),
  })
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), {
    message: 'нужно хотя бы одно поле',
  });
export type UpdateRoutineRequest = z.infer<typeof UpdateRoutineRequestSchema>;

export const RoutineImportRequestSchema = z.strictObject({
  folderId: IdSchema,
  bundle: RoutineExportSchema,
  slug: RoutineSlugSchema.optional(),
  name: z.string().trim().min(1).max(200).optional(),
});
export type RoutineImportRequest = z.infer<typeof RoutineImportRequestSchema>;

export const RoutineImportResponseSchema = z.strictObject({
  routine: RoutineSchema,
  draftVersion: RoutineVersionViewSchema,
  missingElements: z.array(z.strictObject({ key: ElementKeySchema, version: SemverSchema })),
});
export type RoutineImportResponse = z.infer<typeof RoutineImportResponseSchema>;

/** `POST /routines/:id/clone` (U03): новая DRAFT-рутина с копией графа; секреты — только ссылками. */
export const CloneRoutineRequestSchema = z.strictObject({
  folderId: IdSchema.optional(),
  name: z.string().trim().min(1).max(200).optional(),
});
export type CloneRoutineRequest = z.infer<typeof CloneRoutineRequestSchema>;
