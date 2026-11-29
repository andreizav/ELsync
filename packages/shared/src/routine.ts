import { z } from 'zod';
import {
  ElementKeySchema,
  IdSchema,
  IsoDateTimeSchema,
  SemverSchema,
  TenantIdSchema,
} from './common.js';
import { LifecycleStatusSchema } from './element.js';
import { ContextModeSchema } from './payload.js';

export const ExecutionModeSchema = z.enum(['auto', 'step_confirm']);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const TriggerTypeSchema = z.enum([
  'MANUAL',
  'CRON',
  'CALENDAR',
  'FILE_WATCH',
  'DRIVE_CHANGES',
  'EVENT',
]);
export type TriggerType = z.infer<typeof TriggerTypeSchema>;

/**
 * Идентификаторы: во всех контрактах, REST и WS `nodeId` ≡ `GraphNode.id` ≡ `NodeInstance.nodeKey`
 * (стабилен между версиями); `TriggerSpec.id` ≡ `Trigger.triggerKey`. Суррогатные
 * `NodeInstance.id` / `Trigger.id` наружу не отдаются (§6.1).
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
export type GraphNode = z.infer<typeof GraphNodeSchema>;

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

/** Реактивные триггеры берут путь/папку из узла-источника, поэтому `sourceNodeId` у них обязателен. */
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
export type TriggerSpec = z.infer<typeof TriggerSpecSchema>;

/**
 * Граф рутины. Здесь — только структурная целостность (уникальные id, ссылки на существующие узлы);
 * DAG, запрет join, kinds и configSchema проверяет валидатор графа (T04).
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
export type RoutineGraph = z.infer<typeof RoutineGraphSchema>;

/** Slug — часть имени ветки (`feat/routine-<slug>`) и пути скилла, поэтому только [a-z0-9-]. */
export const RoutineSlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug: строчные латинские буквы, цифры и одиночные дефисы');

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
  draftVersionId: IdSchema.optional(),
  publishedVersionId: IdSchema.optional(),
  worktreeJobId: IdSchema.optional(),
});
export type Routine = z.infer<typeof RoutineSchema>;

/** Экспорт рутины (без секретов). */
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
export type RoutineExport = z.infer<typeof RoutineExportSchema>;
