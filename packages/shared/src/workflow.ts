import { z } from 'zod';
import {
  IdSchema,
  IsoDateTimeSchema,
  NamespaceSchema,
  SemverSchema,
  TenantIdSchema,
} from './common.js';
import { LifecycleStatusSchema, type ElementKind } from './element.js';
import { MAIN_PORT, NodeKeySchema, nodeKindOfKey, resolveNodeKey, type NodeKind } from './node.js';
import { ContextModeSchema } from './payload.js';
import {
  ExecutionModeSchema,
  CloneRoutineRequestSchema,
  CreateRoutineRequestSchema,
  RoutineExportSchema,
  RoutineGraphSchema,
  UpdateRoutineRequestSchema,
  RoutineSlugSchema,
  type RoutineExport,
  type RoutineGraph,
  type TriggerSpec,
} from './routine.js';

/**
 * Сценарий и граф V3 (spec §3.4, заменяет `routine.ts`).
 * Имена `GraphNodeV3`/`GraphEdgeV3` временные: `GraphNode`/`GraphEdge` пока заняты V2-формой,
 * которой пользуются сервер и web (переименование — V3-06/07, снятие суффикса — V3-28).
 */

export const TriggerActivationSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('manual') }),
  /** local.folder.trigger */
  z.strictObject({ mode: z.literal('watch'), debounceMs: z.int().min(0).max(600_000).optional() }),
  /** gdrive.folder.trigger */
  z.strictObject({ mode: z.literal('poll'), pollSec: z.int().min(15).max(86_400) }),
  /** schedule.cron.trigger и любой enumerate-триггер */
  z.strictObject({
    mode: z.literal('schedule'),
    cron: z.string().min(1).max(120),
    tz: z.string().min(1).max(64),
  }),
  /** webhook.http.trigger */
  z.strictObject({
    mode: z.literal('webhook'),
    method: z.enum(['GET', 'POST']),
    path: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[a-z0-9][a-z0-9/_-]*$/, 'путь вебхука: [a-z0-9/_-]'),
  }),
  /** chat.command.trigger (`/photos-bw`) */
  z.strictObject({
    mode: z.literal('chat_command'),
    command: z.string().regex(/^\/[a-z0-9][a-z0-9_-]{0,31}$/, 'команда вида /photos-bw'),
  }),
  /** whatsapp/telegram/device (Фазы 3+) */
  z.strictObject({ mode: z.literal('event'), channel: z.string().min(1).max(100) }),
]);
export type TriggerActivation = z.infer<typeof TriggerActivationSchema>;

const PortNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_]+$/);

/** Узел графа V3. `id` ≡ `nodeId` ≡ `NodeInstance.nodeKey` (uuid v7, стабилен между версиями). */
export const GraphNodeV3Schema = z.strictObject({
  id: IdSchema,
  /** `NodeManifest.key` */
  nodeType: NodeKeySchema,
  nodeVersion: SemverSchema,
  label: z.string().min(1).max(200),
  config: z.unknown(),
  /** Только TRIGGER; enabled триггера = Workflow.enabled ∧ !node.disabled. */
  activation: TriggerActivationSchema.optional(),
  disabled: z.boolean().optional(),
  contextMode: ContextModeSchema.default('result_only'),
  /** Только DESTINATION, по умолчанию true. */
  preserveIncomingKind: z.boolean().optional(),
  status: LifecycleStatusSchema,
  approved: z.boolean(),
  position: z.strictObject({ x: z.number(), y: z.number() }),
});
export type GraphNodeV3 = z.infer<typeof GraphNodeV3Schema>;

export const GraphEdgeV3Schema = z
  .strictObject({
    id: IdSchema,
    from: IdSchema,
    fromPort: PortNameSchema.default(MAIN_PORT),
    to: IdSchema,
    toPort: PortNameSchema.default(MAIN_PORT),
  })
  .refine((edge) => edge.from !== edge.to, {
    message: 'ребро не может замыкать узел сам на себя',
    path: ['to'],
  });
export type GraphEdgeV3 = z.infer<typeof GraphEdgeV3Schema>;

/** Граф сценария v2. Схема — структурная целостность; DAG и порты — `findWorkflowGraphIssues`. */
export const WorkflowGraphSchema = z
  .strictObject({
    schemaVersion: z.literal(2),
    nodes: z.array(GraphNodeV3Schema),
    edges: z.array(GraphEdgeV3Schema),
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
    const links = new Set<string>();
    graph.edges.forEach((edge, i) => {
      if (edgeIds.has(edge.id)) issue(`повторяющийся id ребра ${edge.id}`, ['edges', i, 'id']);
      edgeIds.add(edge.id);
      for (const end of ['from', 'to'] as const) {
        if (!nodeIds.has(edge[end])) {
          issue(`ребро ссылается на неизвестный узел ${edge[end]}`, ['edges', i, end]);
        }
      }
      const link = `${edge.from}:${edge.fromPort}->${edge.to}:${edge.toPort}`;
      if (links.has(link)) issue(`повторяющаяся связь ${link}`, ['edges', i]);
      links.add(link);
    });
  });
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

export interface WorkflowGraphIssue {
  code:
    | 'GRAPH_CYCLE'
    | 'TRIGGER_HAS_INPUT'
    | 'DESTINATION_HAS_OUTPUT'
    | 'ACTIVATION_NOT_TRIGGER'
    | 'UNKNOWN_PORT'
    | 'NO_TRIGGER';
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface WorkflowGraphCheckOptions {
  /** Порты узла по `nodeType` (из каталога). Не задано — порты не проверяются. */
  ports?: (nodeType: string) => { inputs: string[]; outputs: string[] } | undefined;
  /** Строгая проверка запуска/публикации: нужен хотя бы один TRIGGER. В DRAFT — false. */
  strict?: boolean;
}

/**
 * Проверка инвариантов графа (spec §1, инвариант 1): DAG без циклов, у TRIGGER нет входов,
 * у DESTINATION — выходов, `activation` только у TRIGGER, порты существуют.
 */
export function findWorkflowGraphIssues(
  graph: WorkflowGraph,
  options: WorkflowGraphCheckOptions = {},
): WorkflowGraphIssue[] {
  const issues: WorkflowGraphIssue[] = [];
  const kinds = new Map<string, NodeKind | null>(
    graph.nodes.map((n) => [n.id, nodeKindOfKey(n.nodeType)]),
  );
  const types = new Map(graph.nodes.map((n) => [n.id, n.nodeType]));

  for (const node of graph.nodes) {
    if (node.activation !== undefined && kinds.get(node.id) !== 'TRIGGER') {
      issues.push({
        code: 'ACTIVATION_NOT_TRIGGER',
        message: `activation допустима только у TRIGGER (${node.label})`,
        nodeId: node.id,
      });
    }
  }
  for (const edge of graph.edges) {
    if (kinds.get(edge.to) === 'TRIGGER') {
      issues.push({
        code: 'TRIGGER_HAS_INPUT',
        message: 'в TRIGGER не входят рёбра',
        edgeId: edge.id,
      });
    }
    if (kinds.get(edge.from) === 'DESTINATION') {
      issues.push({
        code: 'DESTINATION_HAS_OUTPUT',
        message: 'из DESTINATION не выходят рёбра',
        edgeId: edge.id,
      });
    }
    if (options.ports) {
      const from = options.ports(types.get(edge.from) ?? '');
      const to = options.ports(types.get(edge.to) ?? '');
      if (from && !from.outputs.includes(edge.fromPort)) {
        issues.push({
          code: 'UNKNOWN_PORT',
          message: `нет выхода ${edge.fromPort}`,
          edgeId: edge.id,
        });
      }
      if (to && !to.inputs.includes(edge.toPort)) {
        issues.push({ code: 'UNKNOWN_PORT', message: `нет входа ${edge.toPort}`, edgeId: edge.id });
      }
    }
  }

  // Цикл — Kahn: узлы, не попавшие в топологический порядок, лежат на цикле.
  const indegree = new Map(graph.nodes.map((n) => [n.id, 0]));
  const next = new Map<string, string[]>(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) {
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
    next.get(e.from)?.push(e.to);
  }
  const queue = [...indegree].filter(([, d]) => d === 0).map(([id]) => id);
  let visited = 0;
  while (queue.length > 0) {
    const id = queue.shift() ?? '';
    visited += 1;
    for (const to of next.get(id) ?? []) {
      const d = (indegree.get(to) ?? 0) - 1;
      indegree.set(to, d);
      if (d === 0) queue.push(to);
    }
  }
  if (visited < graph.nodes.length) {
    const onCycle = [...indegree].find(([, d]) => d > 0)?.[0];
    issues.push({
      code: 'GRAPH_CYCLE',
      message: 'граф сценария должен быть DAG (найден цикл)',
      ...(onCycle && { nodeId: onCycle }),
    });
  }

  if (options.strict && ![...kinds.values()].includes('TRIGGER')) {
    issues.push({ code: 'NO_TRIGGER', message: 'у сценария нет ни одного TRIGGER' });
  }
  return issues;
}

export const WorkflowSlugSchema = RoutineSlugSchema;

export const WorkflowSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  namespace: NamespaceSchema,
  folderId: IdSchema,
  slug: WorkflowSlugSchema,
  name: z.string().min(1).max(200),
  description: z.string().max(4000).optional(),
  status: LifecycleStatusSchema,
  enabled: z.boolean(),
  executionMode: ExecutionModeSchema,
  concurrency: z.int().min(1).max(64),
  /** Сдвиг приоритета очереди ±2. */
  priority: z.int().min(-2).max(2),
  draftVersionId: IdSchema.optional(),
  publishedVersionId: IdSchema.optional(),
  worktreeJobId: IdSchema.optional(),
});
export type Workflow = z.infer<typeof WorkflowSchema>;

export const WorkflowVersionSchema = z.strictObject({
  id: IdSchema,
  workflowId: IdSchema,
  version: z.int().positive(),
  status: LifecycleStatusSchema,
  graph: WorkflowGraphSchema,
  gitBranch: z.string().nullable(),
  gitCommit: z.string().nullable(),
  createdBy: z.string().min(1),
  createdAt: IsoDateTimeSchema,
});
export type WorkflowVersion = z.infer<typeof WorkflowVersionSchema>;

export const WorkflowDetailSchema = z.strictObject({
  workflow: WorkflowSchema,
  draftVersion: WorkflowVersionSchema.nullable(),
  publishedVersion: WorkflowVersionSchema.nullable(),
});
export type WorkflowDetail = z.infer<typeof WorkflowDetailSchema>;

// ── REST V3 `/api/v1/workflows/*` (V3-06): тела запросов совпадают с V2 по полям ──

export const CreateWorkflowRequestSchema = CreateRoutineRequestSchema;
export type CreateWorkflowRequest = z.infer<typeof CreateWorkflowRequestSchema>;
export const UpdateWorkflowRequestSchema = UpdateRoutineRequestSchema;
export type UpdateWorkflowRequest = z.infer<typeof UpdateWorkflowRequestSchema>;
export const CloneWorkflowRequestSchema = CloneRoutineRequestSchema;
export type CloneWorkflowRequest = z.infer<typeof CloneWorkflowRequestSchema>;

/** `DELETE /folders/:id?cascade=true` — каскадное удаление папки со вложенными папками и сценариями. */
export const DeleteFolderQuerySchema = z.strictObject({
  cascade: z
    .preprocess(
      (v) => (v === 'true' || v === '1' ? true : v === 'false' || v === '0' ? false : v),
      z.boolean(),
    )
    .default(false),
});
export type DeleteFolderQuery = z.infer<typeof DeleteFolderQuerySchema>;

/** `POST /project/reset` — полная очистка папок, сценариев и запусков текущего проекта. */
export const ResetProjectResponseSchema = z.strictObject({
  deletedFolders: z.int().min(0),
  deletedWorkflows: z.int().min(0),
  deletedRuns: z.int().min(0),
});
export type ResetProjectResponse = z.infer<typeof ResetProjectResponseSchema>;

/** `POST /workflows/import`: `bundle` — `elsync.workflow` v2 или `elsync.routine` v1. */
export const WorkflowImportRequestSchema = z.strictObject({
  folderId: IdSchema,
  bundle: z.unknown(),
  slug: RoutineSlugSchema.optional(),
  name: z.string().trim().min(1).max(200).optional(),
});
export type WorkflowImportRequest = z.infer<typeof WorkflowImportRequestSchema>;

/** Экспорт сценария (без секретов). */
export const WorkflowExportSchema = z.strictObject({
  format: z.literal('elsync.workflow'),
  formatVersion: z.literal(2),
  exportedAt: IsoDateTimeSchema,
  workflow: WorkflowSchema.pick({
    name: true,
    slug: true,
    description: true,
    executionMode: true,
    concurrency: true,
    priority: true,
  }),
  graph: WorkflowGraphSchema,
  nodes: z.array(z.strictObject({ key: NodeKeySchema, version: SemverSchema })),
});
export type WorkflowExport = z.infer<typeof WorkflowExportSchema>;

/** Ответ импорта и клона: новый DRAFT-сценарий и узлы, которых нет в каталоге. */
export const WorkflowImportResponseSchema = z.strictObject({
  workflow: WorkflowSchema,
  draftVersion: WorkflowVersionSchema,
  missingNodes: z.array(z.strictObject({ key: z.string().min(1), version: SemverSchema })),
});
export type WorkflowImportResponse = z.infer<typeof WorkflowImportResponseSchema>;

// ── Миграция графа v1 → v2 и импорт `elsync.routine` v1 ────────────

export interface MigrateGraphOptions {
  /** Вид узла V2 по ключу (из каталога). Не задан — по суффиксу (`guessElementKind`). */
  elementKind?: (elementKey: string) => ElementKind | undefined;
  /** Предупреждения о неоднозначностях (несколько триггеров на узел и т. п.). */
  onWarning?: (message: string) => void;
}

function activationOf(trigger: TriggerSpec): z.input<typeof TriggerActivationSchema> | null {
  switch (trigger.type) {
    case 'MANUAL':
      return null;
    case 'CRON':
      return { mode: 'schedule', cron: trigger.config.expr, tz: trigger.config.tz };
    case 'FILE_WATCH':
      return {
        mode: 'watch',
        ...(trigger.config.debounceMs !== undefined && { debounceMs: trigger.config.debounceMs }),
      };
    case 'DRIVE_CHANGES':
      return { mode: 'poll', pollSec: trigger.config.pollSec ?? 60 };
    case 'CALENDAR':
    case 'EVENT':
      return { mode: 'event', channel: trigger.type.toLowerCase() };
  }
}

/**
 * Граф v1 (V2) → v2 (V3): SOURCE + его `TriggerSpec` → TRIGGER-узел с `activation`
 * (`MANUAL` неявный: ручной запуск доступен любому триггеру); выключенный триггер → `disabled`;
 * ключи узлов — `NODE_KEY_ALIASES` / суффикс вида; рёбра получают порты `main`.
 * Идемпотентна: граф v2 возвращается как есть.
 */
export function migrateGraphV1toV2(
  graph: RoutineGraph | WorkflowGraph,
  options: MigrateGraphOptions = {},
): WorkflowGraph {
  if (graph.schemaVersion === 2) return WorkflowGraphSchema.parse(graph);
  const warn = options.onWarning ?? (() => undefined);
  const kindOf = (key: string): ElementKind | undefined => options.elementKind?.(key);

  const sourceIds = graph.nodes
    .filter((n) => nodeKindOfKey(resolveNodeKey(n.elementKey, kindOf(n.elementKey))) === 'TRIGGER')
    .map((n) => n.id);
  const activations = new Map<
    string,
    { activation: z.input<typeof TriggerActivationSchema>; enabled: boolean }
  >();
  for (const trigger of graph.triggers) {
    const activation = activationOf(trigger);
    if (activation === null) continue;
    const target = trigger.sourceNodeId ?? sourceIds.find((id) => !activations.has(id));
    if (target === undefined || !sourceIds.includes(target)) {
      warn(`триггер ${trigger.id} (${trigger.type}) не привязан к узлу-триггеру — пропущен`);
      continue;
    }
    if (activations.has(target)) {
      warn(`у узла ${target} несколько триггеров — оставлен первый, ${trigger.type} пропущен`);
      continue;
    }
    activations.set(target, { activation, enabled: trigger.enabled });
  }

  return WorkflowGraphSchema.parse({
    schemaVersion: 2,
    nodes: graph.nodes.map((n) => {
      const trigger = activations.get(n.id);
      return {
        id: n.id,
        nodeType: resolveNodeKey(n.elementKey, kindOf(n.elementKey)),
        nodeVersion: n.elementVersion,
        label: n.label,
        config: n.config,
        ...(trigger && { activation: trigger.activation }),
        ...(trigger && !trigger.enabled && { disabled: true }),
        contextMode: n.contextMode,
        ...(n.preserveIncomingKind !== undefined && {
          preserveIncomingKind: n.preserveIncomingKind,
        }),
        status: n.status,
        approved: n.approved,
        position: n.position,
      };
    }),
    edges: graph.edges.map((e) => ({
      id: e.id,
      from: e.from,
      fromPort: e.fromPort ?? MAIN_PORT,
      to: e.to,
      toPort: e.toPort ?? MAIN_PORT,
    })),
  });
}

/** Экспорт v1 (`elsync.routine`) → v2 (`elsync.workflow`). */
export function migrateRoutineExport(
  bundle: RoutineExport,
  options: MigrateGraphOptions = {},
): WorkflowExport {
  return WorkflowExportSchema.parse({
    format: 'elsync.workflow',
    formatVersion: 2,
    exportedAt: bundle.exportedAt,
    workflow: bundle.routine,
    graph: migrateGraphV1toV2(bundle.graph, options),
    nodes: bundle.elements.map((e) => ({
      key: resolveNodeKey(e.key, options.elementKind?.(e.key)),
      version: e.version,
    })),
  });
}

/** Импорт файла сценария: принимает `elsync.workflow` v2 и `elsync.routine` v1 (spec §3.4). */
export function parseWorkflowImport(
  input: unknown,
  options: MigrateGraphOptions = {},
): WorkflowExport {
  const format = (input as { format?: unknown } | null)?.format;
  if (format === 'elsync.routine') {
    return migrateRoutineExport(RoutineExportSchema.parse(input), options);
  }
  return WorkflowExportSchema.parse(input);
}

// ── Обратный мост v2 → v1 (V2-представление `/routines/*` поверх графа v2; до V3-28) ──

/** `activation` TRIGGER-узла, которую не умеет движок V2 (вебхук, чат-команда) — до V3-13. */
export class GraphDowngradeError extends Error {
  constructor(
    message: string,
    readonly nodeId: string,
  ) {
    super(message);
    this.name = 'GraphDowngradeError';
  }
}

function triggerOf(
  nodeId: string,
  activation: TriggerActivation,
  enabled: boolean,
  previous: TriggerSpec | undefined,
): TriggerSpec | null {
  const reuseId = (type: TriggerSpec['type']): string =>
    previous && previous.type === type ? previous.id : nodeId;
  switch (activation.mode) {
    case 'manual':
      return null;
    case 'schedule':
      return {
        id: reuseId('CRON'),
        type: 'CRON',
        enabled,
        sourceNodeId: nodeId,
        config: { expr: activation.cron, tz: activation.tz },
      };
    case 'watch':
      return {
        id: reuseId('FILE_WATCH'),
        type: 'FILE_WATCH',
        enabled,
        sourceNodeId: nodeId,
        config: {
          ...(activation.debounceMs !== undefined && { debounceMs: activation.debounceMs }),
        },
      };
    case 'poll':
      return {
        id: reuseId('DRIVE_CHANGES'),
        type: 'DRIVE_CHANGES',
        enabled,
        sourceNodeId: nodeId,
        config: { pollSec: activation.pollSec },
      };
    case 'event': {
      const type = activation.channel === 'calendar' ? 'CALENDAR' : 'EVENT';
      return {
        id: reuseId(type),
        type,
        enabled,
        sourceNodeId: nodeId,
        config: previous && previous.type === type ? previous.config : {},
      };
    }
    case 'webhook':
    case 'chat_command':
      throw new GraphDowngradeError(
        `активация ${activation.mode} узла ${nodeId} появится с DAG-раннером V3 (V3-13)`,
        nodeId,
      );
  }
}

/**
 * Граф v2 (V3) → v1 (V2) для записи `PUT /workflows/:id/draft-graph`, пока движок хранит v1.
 * `nodeType` пишется в `elementKey` как есть (реестр и каталог понимают ключи V3);
 * `activation` → `TriggerSpec` (id сохраняется из `previous`, иначе = id узла); ручные триггеры
 * `previous` сохраняются (в V3 ручной запуск неявный). Порты `main` опускаются.
 */
export function migrateGraphV2toV1(
  graph: WorkflowGraph,
  previous?: RoutineGraph | null,
  /** `nodeType` → ключ строки каталога (сгенерированные V2-узлы вне `NODE_KEY_ALIASES`). */
  elementKeyOf: (nodeType: string) => string = (nodeType) => nodeType,
  /**
   * V3-13: `skip` — активации без аналога в V2 (вебхук, чат-команда) опускаются, а не бросают
   * `GraphDowngradeError` (V2-представление `/routines/*` поверх хранимого графа v2).
   */
  unsupported: 'throw' | 'skip' = 'throw',
): RoutineGraph {
  const parsed = WorkflowGraphSchema.parse(graph);
  const nodeIds = new Set(parsed.nodes.map((n) => n.id));
  const previousTriggers = previous?.triggers ?? [];
  const triggers: TriggerSpec[] = previousTriggers.filter(
    (t) => t.type === 'MANUAL' && (t.sourceNodeId === undefined || nodeIds.has(t.sourceNodeId)),
  );
  for (const node of parsed.nodes) {
    if (!node.activation) continue;
    const prev = previousTriggers.find((t) => t.type !== 'MANUAL' && t.sourceNodeId === node.id);
    let trigger: TriggerSpec | null;
    try {
      trigger = triggerOf(node.id, node.activation, node.disabled !== true, prev);
    } catch (error) {
      if (unsupported === 'skip' && error instanceof GraphDowngradeError) continue;
      throw error;
    }
    if (trigger) triggers.push(trigger);
  }
  return RoutineGraphSchema.parse({
    schemaVersion: 1,
    nodes: parsed.nodes.map((n) => ({
      id: n.id,
      elementKey: elementKeyOf(n.nodeType),
      elementVersion: n.nodeVersion,
      label: n.label,
      config: n.config,
      contextMode: n.contextMode,
      ...(n.preserveIncomingKind !== undefined && { preserveIncomingKind: n.preserveIncomingKind }),
      status: n.status,
      approved: n.approved,
      position: n.position,
    })),
    edges: parsed.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      ...(e.fromPort !== MAIN_PORT && { fromPort: e.fromPort }),
      ...(e.toPort !== MAIN_PORT && { toPort: e.toPort }),
    })),
    triggers,
  });
}

/** Экспорт v2 (`elsync.workflow`) → v1 (`elsync.routine`) для импорта движком V2 (до V3-13). */
export function workflowExportToRoutineExport(bundle: WorkflowExport): RoutineExport {
  return RoutineExportSchema.parse({
    format: 'elsync.routine',
    formatVersion: 1,
    exportedAt: bundle.exportedAt,
    routine: bundle.workflow,
    graph: migrateGraphV2toV1(bundle.graph),
    elements: bundle.nodes,
  });
}
