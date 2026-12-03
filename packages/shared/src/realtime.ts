import { z } from 'zod';
import {
  AgentGatesResultSchema,
  AgentJobStatusSchema,
  AgentMessageSchema,
  PreviewLifecycleStatusSchema,
  PublishStageSchema,
  UserInputRequestSchema,
} from './agent.js';
import { AlertSchema } from './alert.js';
import { ErrorBodySchema, HealthComponentsSchema } from './api.js';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema } from './common.js';
import { REALTIME_NAMESPACE, REALTIME_PATH } from './constants.js';
import { LifecycleStatusSchema } from './element.js';
import { RoutineGraphSchema } from './routine.js';
import {
  RunProgressSchema,
  RunStatusSchema,
  RunTargetSchema,
  StepStatusSchema,
  WorkflowRunProgressSchema,
} from './run.js';
import { ChatMessageSchema, ChatToolCallSchema } from './chat.js';
import { WorkflowGraphSchema, migrateGraphV1toV2 } from './workflow.js';
import { ProviderTypeSchema } from './settings.js';

/** Socket.IO: namespace и путь (§9). */
export { REALTIME_NAMESPACE, REALTIME_PATH };

export const CoreStatusSchema = z.enum(['active', 'degraded', 'restarting']);

const runLifecycleSchema = z.strictObject({
  runId: IdSchema,
  routineId: IdSchema,
  status: RunStatusSchema,
  target: RunTargetSchema,
});

/** Схемы `data` событий server → client (§9). Ключ — `type` конверта. */
export const RealtimeEventSchemas = {
  'core.status': z.strictObject({ status: CoreStatusSchema, components: HealthComponentsSchema }),
  'tree.changed': z.strictObject({ folderId: IdSchema.optional(), routineId: IdSchema.optional() }),
  'routine.updated': z.strictObject({
    routineId: IdSchema,
    status: LifecycleStatusSchema,
    draftVersionId: IdSchema.optional(),
    publishedVersionId: IdSchema.optional(),
    /** V3-06: для дубля `workflow.updated` (до V3-07). */
    enabled: z.boolean().optional(),
  }),
  'routine.graph.updated': z.strictObject({
    routineId: IdSchema,
    versionId: IdSchema,
    graph: RoutineGraphSchema,
  }),
  'run.queued': runLifecycleSchema,
  'run.started': runLifecycleSchema,
  'run.finished': runLifecycleSchema,
  'run.progress': RunProgressSchema,
  'run.step.updated': z.strictObject({
    runId: IdSchema,
    stepId: IdSchema,
    nodeId: IdSchema,
    itemKey: z.string().min(1),
    status: StepStatusSchema,
    attempt: z.int().nonnegative(),
    error: ErrorBodySchema.optional(),
    /** V3-06: item триггера (`run_items.id`) — для дубля `workflow.run.step.updated`. */
    rootItemId: IdSchema.optional(),
  }),
  'run.step.awaiting_confirm': z.strictObject({
    runId: IdSchema,
    stepId: IdSchema,
    nodeId: IdSchema,
    itemLabel: z.string(),
    inputPreview: z.unknown(),
    /** V3-06: item триггера — для дубля `workflow.run.step.awaiting_confirm`. */
    rootItemId: IdSchema.optional(),
  }),
  'alert.created': AlertSchema,
  'alert.updated': AlertSchema,
  'agent.job.status': z.strictObject({
    jobId: IdSchema,
    status: AgentJobStatusSchema,
    previewUrl: z.string().min(1).optional(),
    previewStatus: PreviewLifecycleStatusSchema.optional(),
    error: z.string().min(1).optional(),
  }),
  /** Стрим текста агента — чанками `kind: 'progress'`. */
  'agent.message': AgentMessageSchema,
  'agent.input_request': UserInputRequestSchema,
  'agent.gates.result': AgentGatesResultSchema,
  'agent.publish.progress': z.strictObject({
    jobId: IdSchema,
    stage: PublishStageSchema,
    ok: z.boolean(),
    message: z.string().optional(),
  }),
  /** Новое сообщение Чата проекта (в т.ч. асинхронный ответ FILE_WRITE с `fileDiff`). */
  'chat.message': ChatMessageSchema,
  'usage.updated': z.strictObject({
    provider: ProviderTypeSchema,
    modelId: z.string().min(1),
    inputTokens: z.int().nonnegative(),
    outputTokens: z.int().nonnegative(),
    /** null — цена модели не задана (§11.3). */
    costUsd: z.number().nonnegative().nullable(),
  }),
  /** UI показывает баннер и переподключается. */
  'server.restarting': z.strictObject({
    reason: z.enum(['publish', 'deploy']),
    etaSec: z.int().nonnegative(),
  }),
} as const;

export type RealtimeEventType = keyof typeof RealtimeEventSchemas;

/** Типизированная карта событий server → client: `type` → `data`. */
export type RealtimeEvents = {
  [K in RealtimeEventType]: z.infer<(typeof RealtimeEventSchemas)[K]>;
};

export const REALTIME_EVENT_TYPES = Object.keys(RealtimeEventSchemas) as [
  RealtimeEventType,
  ...RealtimeEventType[],
];

export type RealtimeRoomKind = 'tenant' | 'routine' | 'run' | 'job' | 'chat';

/** В какие комнаты публикуется событие (таблица §9). */
export const REALTIME_EVENT_ROOMS = {
  'core.status': ['tenant'],
  'tree.changed': ['tenant'],
  'routine.updated': ['routine'],
  'routine.graph.updated': ['routine'],
  'run.queued': ['routine', 'run'],
  'run.started': ['routine', 'run'],
  'run.finished': ['routine', 'run'],
  'run.progress': ['routine', 'run'],
  'run.step.updated': ['run'],
  'run.step.awaiting_confirm': ['run'],
  'alert.created': ['tenant'],
  'alert.updated': ['tenant'],
  'agent.job.status': ['job', 'routine'],
  'agent.message': ['job'],
  'agent.input_request': ['job', 'tenant'],
  'agent.gates.result': ['job'],
  'agent.publish.progress': ['job', 'tenant'],
  'chat.message': ['chat'],
  'usage.updated': ['tenant'],
  'server.restarting': ['tenant'],
} as const satisfies Record<RealtimeEventType, readonly RealtimeRoomKind[]>;

/** Конверт каждого события: `{ type, ts, tenantId, data }`. */
export interface RealtimeEnvelope<K extends RealtimeEventType = RealtimeEventType> {
  type: K;
  ts: string;
  tenantId: string;
  data: RealtimeEvents[K];
}

const envelopeBaseSchema = z.strictObject({
  type: z.enum(REALTIME_EVENT_TYPES),
  ts: IsoDateTimeSchema,
  tenantId: TenantIdSchema,
  data: z.unknown(),
});

/** Разбор конверта: сначала тип события, затем `data` по схеме этого типа. */
export function parseRealtimeEnvelope(input: unknown): RealtimeEnvelope {
  const base = envelopeBaseSchema.parse(input);
  const data: unknown = RealtimeEventSchemas[base.type].parse(base.data);
  return { ...base, data } as RealtimeEnvelope;
}

// ── client → server ────────────────────────────────────────────────

/** Комната подписки (`chat:<threadId>` — тред Чата проекта); `tenant:<id>` клиент получает автоматически. */
export const RealtimeRoomSchema = z
  .string()
  .regex(
    /^(workflow|routine|run|job|chat):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    'комната вида workflow:<uuid>',
  );
export type RealtimeRoom = z.infer<typeof RealtimeRoomSchema>;

export const RealtimeClientEventSchemas = {
  subscribe: z.strictObject({ room: RealtimeRoomSchema }),
  unsubscribe: z.strictObject({ room: RealtimeRoomSchema }),
} as const;

export type RealtimeClientEvents = {
  [K in keyof typeof RealtimeClientEventSchemas]: z.infer<(typeof RealtimeClientEventSchemas)[K]>;
};

// ── V3 (spec §11): события `workflow.*`, стриминг пульта, бюджеты, ingestion ──
// Отдельная карта: сервер начинает их публиковать в V3-06 (дубль старых до V3-07),
// затем карты сливаются, а V2-события (`routine.*`, `run.*`) удаляются.

const workflowRunLifecycleSchema = z.strictObject({
  workflowRunId: IdSchema,
  workflowId: IdSchema,
  status: RunStatusSchema,
  target: RunTargetSchema,
});

export const RealtimeEventSchemasV3 = {
  'tree.changed': z.strictObject({
    folderId: IdSchema.optional(),
    workflowId: IdSchema.optional(),
  }),
  'workflow.updated': z.strictObject({
    workflowId: IdSchema,
    status: LifecycleStatusSchema,
    enabled: z.boolean(),
  }),
  'workflow.graph.updated': z.strictObject({
    workflowId: IdSchema,
    versionId: IdSchema,
    graph: WorkflowGraphSchema,
  }),
  'workflow.run.queued': workflowRunLifecycleSchema,
  'workflow.run.started': workflowRunLifecycleSchema,
  'workflow.run.finished': workflowRunLifecycleSchema,
  'workflow.run.progress': WorkflowRunProgressSchema,
  'workflow.run.step.updated': z.strictObject({
    workflowRunId: IdSchema,
    stepId: IdSchema,
    nodeId: IdSchema,
    rootItemId: IdSchema,
    status: StepStatusSchema,
    attempt: z.int().nonnegative(),
    error: ErrorBodySchema.optional(),
  }),
  'workflow.run.step.awaiting_confirm': z.strictObject({
    workflowRunId: IdSchema,
    stepId: IdSchema,
    nodeId: IdSchema,
    rootItemId: IdSchema,
  }),
  /** Только RAM (Socket.IO), в БД не пишется. */
  'chat.stream.delta': z.strictObject({
    messageId: IdSchema,
    seq: z.int().nonnegative(),
    delta: z.string(),
  }),
  'chat.tool_call': ChatToolCallSchema.extend({ messageId: IdSchema }),
  'budget.warning': z.strictObject({
    scope: z.string().min(1),
    scopeId: z.string().min(1).optional(),
    ratio: z.number().nonnegative(),
    action: z.enum(['warn', 'pause', 'local_model']),
  }),
  'budget.exceeded': z.strictObject({
    scope: z.string().min(1),
    scopeId: z.string().min(1).optional(),
    ratio: z.number().nonnegative(),
    action: z.enum(['warn', 'pause', 'local_model']),
  }),
  /** Троттлинг 2 с. */
  'ingestion.stats': z.strictObject({
    accepted: z.int().nonnegative(),
    dropped: z.record(z.string(), z.int().nonnegative()),
    duplicate: z.int().nonnegative(),
  }),
} as const;

export type RealtimeEventTypeV3 = keyof typeof RealtimeEventSchemasV3;
export type RealtimeEventsV3 = {
  [K in RealtimeEventTypeV3]: z.infer<(typeof RealtimeEventSchemasV3)[K]>;
};

/** Комнаты V3: `tenant:<id>`, `workflow:<id>`, `run:<id>`, `job:<id>`, `chat:<threadId>`. */
export type RealtimeRoomKindV3 = 'tenant' | 'workflow' | 'run' | 'job' | 'chat';

export const REALTIME_V3_EVENT_ROOMS = {
  'tree.changed': ['tenant'],
  'workflow.updated': ['workflow'],
  'workflow.graph.updated': ['workflow'],
  'workflow.run.queued': ['workflow', 'run'],
  'workflow.run.started': ['workflow', 'run'],
  'workflow.run.finished': ['workflow', 'run'],
  'workflow.run.progress': ['workflow', 'run'],
  'workflow.run.step.updated': ['run'],
  'workflow.run.step.awaiting_confirm': ['run'],
  'chat.stream.delta': ['chat'],
  'chat.tool_call': ['chat'],
  'budget.warning': ['tenant'],
  'budget.exceeded': ['tenant'],
  'ingestion.stats': ['tenant'],
} as const satisfies Record<RealtimeEventTypeV3, readonly RealtimeRoomKindV3[]>;

/** Разбор конверта V3-события (тип — из `RealtimeEventSchemasV3`). */
export function parseRealtimeEnvelopeV3(input: unknown): {
  type: RealtimeEventTypeV3;
  ts: string;
  tenantId: string;
  data: RealtimeEventsV3[RealtimeEventTypeV3];
} {
  const base = z
    .strictObject({
      type: z.enum(
        Object.keys(RealtimeEventSchemasV3) as [RealtimeEventTypeV3, ...RealtimeEventTypeV3[]],
      ),
      ts: IsoDateTimeSchema,
      tenantId: TenantIdSchema,
      data: z.unknown(),
    })
    .parse(input);
  return { ...base, data: RealtimeEventSchemasV3[base.type].parse(base.data) };
}

/** V2-событие → его V3-дубль (V3-06, до V3-07) или `null`, если дубля нет / данных не хватает. */
export type RealtimeV3Mirror = {
  [K in RealtimeEventTypeV3]: { type: K; data: RealtimeEventsV3[K] };
}[RealtimeEventTypeV3];

/**
 * Дубль V2-событий в словаре V3 (`routine.*` → `workflow.*`, `run.*` → `workflow.run.*`) на время
 * перехода web (снимается в V3-07). Без `enabled`/`rootItemId` в V2-данных дубль не строится.
 */
export function realtimeEventToV3<K extends RealtimeEventType>(
  type: K,
  data: RealtimeEvents[K],
): RealtimeV3Mirror | null {
  const d = data as RealtimeEvents[RealtimeEventType];
  switch (type) {
    case 'routine.updated': {
      const v = d as RealtimeEvents['routine.updated'];
      return {
        type: 'workflow.updated',
        data: { workflowId: v.routineId, status: v.status, enabled: v.enabled ?? true },
      };
    }
    case 'routine.graph.updated': {
      const v = d as RealtimeEvents['routine.graph.updated'];
      return {
        type: 'workflow.graph.updated',
        data: {
          workflowId: v.routineId,
          versionId: v.versionId,
          graph: migrateGraphV1toV2(v.graph),
        },
      };
    }
    case 'run.queued':
    case 'run.started':
    case 'run.finished': {
      const v = d as RealtimeEvents['run.queued'];
      const map = {
        'run.queued': 'workflow.run.queued',
        'run.started': 'workflow.run.started',
        'run.finished': 'workflow.run.finished',
      } as const;
      return {
        type: map[type as 'run.queued' | 'run.started' | 'run.finished'],
        data: {
          workflowRunId: v.runId,
          workflowId: v.routineId,
          status: v.status,
          target: v.target,
        },
      };
    }
    case 'run.progress': {
      const { runId, ...rest } = d as RealtimeEvents['run.progress'];
      return { type: 'workflow.run.progress', data: { workflowRunId: runId, ...rest } };
    }
    case 'run.step.updated': {
      const v = d as RealtimeEvents['run.step.updated'];
      if (v.rootItemId === undefined) return null;
      return {
        type: 'workflow.run.step.updated',
        data: {
          workflowRunId: v.runId,
          stepId: v.stepId,
          nodeId: v.nodeId,
          rootItemId: v.rootItemId,
          status: v.status,
          attempt: v.attempt,
          ...(v.error !== undefined && { error: v.error }),
        },
      };
    }
    case 'run.step.awaiting_confirm': {
      const v = d as RealtimeEvents['run.step.awaiting_confirm'];
      if (v.rootItemId === undefined) return null;
      return {
        type: 'workflow.run.step.awaiting_confirm',
        data: {
          workflowRunId: v.runId,
          stepId: v.stepId,
          nodeId: v.nodeId,
          rootItemId: v.rootItemId,
        },
      };
    }
    default:
      return null;
  }
}
