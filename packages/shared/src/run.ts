import { z } from 'zod';
import { ErrorBodySchema } from './api.js';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema, TriggerTypeSchema } from './common.js';
import {
  ExecutionOriginContextSchema,
  ExecutionTriggerTypeSchema,
  INodeExecutionDataSchema,
} from './execution-data.js';
import { OriginContextSchema } from './origin.js';
import {
  FileRefSchema,
  PayloadKindSchema,
  PayloadMetaSchema,
  ProducedBySchema,
  Sha256HexSchema,
} from './payload.js';

export const RunStatusSchema = z.enum([
  'QUEUED',
  'RUNNING',
  'AWAITING_CONFIRM',
  'PAUSED_ALERT',
  'SUCCEEDED',
  'PARTIAL',
  'FAILED',
  'ABORTED',
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const StepStatusSchema = z.enum([
  'PENDING',
  'RUNNING',
  'AWAITING_CONFIRM',
  'SUCCEEDED',
  'SKIPPED',
  'FAILED',
]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

/** MAIN — основной сервер; PREVIEW — превью-инстанс DEMO-версии. */
export const RunTargetSchema = z.enum(['MAIN', 'PREVIEW']);
export type RunTarget = z.infer<typeof RunTargetSchema>;

const counterSchema = z.int().nonnegative();

/**
 * Прогресс запуска («86 / 100»); `perNode` — по `nodeId` (≡ nodeKey).
 * @deprecated V2 — используйте `WorkflowRunProgressSchema` (V3, снимается в V3-28).
 */
export const RunProgressSchema = z.strictObject({
  runId: IdSchema,
  status: RunStatusSchema,
  /** null, пока источник не сообщил общее число items. */
  itemsTotal: counterSchema.nullable(),
  itemsDone: counterSchema,
  itemsFailed: counterSchema,
  perNode: z.record(z.string(), z.strictObject({ done: counterSchema, failed: counterSchema })),
});
/** @deprecated V2 — используйте `WorkflowRunProgress` (V3, снимается в V3-28). */
export type RunProgress = z.infer<typeof RunProgressSchema>;

export const CreateRunRequestSchema = z.strictObject({
  target: RunTargetSchema.optional(),
  reprocess: z.boolean().default(false),
});
export type CreateRunRequest = z.infer<typeof CreateRunRequestSchema>;

export const RunsQuerySchema = z.strictObject({
  routineId: IdSchema.optional(),
  status: RunStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type RunsQuery = z.infer<typeof RunsQuerySchema>;

export const RunStepsQuerySchema = z.strictObject({
  status: StepStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});
export type RunStepsQuery = z.infer<typeof RunStepsQuerySchema>;

/** @deprecated V2 — используйте `WorkflowRunSchema` (V3, снимается в V3-28). */
export const RunViewSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  routineId: IdSchema,
  routineVersionId: IdSchema,
  status: RunStatusSchema,
  target: RunTargetSchema,
  previewJobId: IdSchema.nullable(),
  triggerType: TriggerTypeSchema,
  triggerId: IdSchema.nullable(),
  priority: z.int(),
  origin: OriginContextSchema,
  itemsTotal: counterSchema.nullable(),
  itemsDone: counterSchema,
  itemsFailed: counterSchema,
  itemsSkipped: counterSchema,
  reprocess: z.boolean(),
  queuedAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  error: ErrorBodySchema.nullable(),
});
/** @deprecated V2 — используйте `WorkflowRun` (V3, снимается в V3-28). */
export type RunView = z.infer<typeof RunViewSchema>;

/** @deprecated V2 — используйте `WorkflowRunStepSchema` (V3, снимается в V3-28). */
export const RunStepViewSchema = z.strictObject({
  id: IdSchema,
  runId: IdSchema,
  runItemId: IdSchema,
  itemKey: z.string().min(1),
  itemLabel: z.string(),
  nodeId: IdSchema,
  status: StepStatusSchema,
  attempt: counterSchema,
  inputSnapshotId: IdSchema.nullable(),
  outputSnapshotId: IdSchema.nullable(),
  error: ErrorBodySchema.nullable(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  durationMs: counterSchema.nullable(),
});
/** @deprecated V2 — используйте `WorkflowRunStep` (V3, снимается в V3-28). */
export type RunStepView = z.infer<typeof RunStepViewSchema>;

/** Предел превью `data` снапшота в журнале шагов (сериализованно, UTF-8); больше — усекается. */
export const SNAPSHOT_DATA_PREVIEW_BYTES = 16 * 1024;

/**
 * Снапшот входа/выхода шага для журнала (`GET /runs/:id/snapshots/:snapshotId`).
 * Поля конверта `PipelineDataPayload`; `data` — превью: при `dataTruncated` это строка
 * с началом сериализованного JSON, полный размер — `dataBytes`. Бинарь — только ссылками в `files`.
 * @deprecated V2 — используйте `ExecutionSnapshotViewSchema` (V3, снимается в V3-28).
 */
export const PayloadSnapshotViewSchema = z.strictObject({
  id: IdSchema,
  runId: IdSchema,
  kind: PayloadKindSchema,
  itemKey: z.string().min(1),
  producedBy: ProducedBySchema,
  lineage: z.array(IdSchema),
  meta: PayloadMetaSchema,
  files: z.array(FileRefSchema),
  data: z.unknown().optional(),
  dataBytes: counterSchema,
  dataTruncated: z.boolean(),
  createdAt: IsoDateTimeSchema,
});
/** @deprecated V2 — используйте `ExecutionSnapshotView` (V3, снимается в V3-28). */
export type PayloadSnapshotView = z.infer<typeof PayloadSnapshotViewSchema>;

export const ConfirmStepDecisionSchema = z.enum(['continue', 'skip', 'abort']);
export type ConfirmStepDecision = z.infer<typeof ConfirmStepDecisionSchema>;

export const ConfirmStepRequestSchema = z.strictObject({
  decision: ConfirmStepDecisionSchema,
});
export type ConfirmStepRequest = z.infer<typeof ConfirmStepRequestSchema>;

// ── V3 (spec §3.5): WorkflowRun, WorkflowRunStep, DeliveryReceipt ────
// V2-формы выше (`RunView`, `RunStepView`, `RunProgress`, `PayloadSnapshotView`) — @deprecated,
// живут до переименования сервера (V3-06) и web (V3-07).

/** Прогресс запуска V3 (`workflow.run.progress`, 250 мс); `perNode` — по `nodeId`. */
export const WorkflowRunProgressSchema = z.strictObject({
  workflowRunId: IdSchema,
  status: RunStatusSchema,
  itemsTotal: counterSchema.nullable(),
  itemsDone: counterSchema,
  itemsFailed: counterSchema,
  perNode: z.record(z.string(), z.strictObject({ done: counterSchema, failed: counterSchema })),
});
export type WorkflowRunProgress = z.infer<typeof WorkflowRunProgressSchema>;

export const WorkflowRunSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  workflowId: IdSchema,
  workflowVersionId: IdSchema,
  status: RunStatusSchema,
  target: RunTargetSchema,
  previewJobId: IdSchema.nullable(),
  triggerType: ExecutionTriggerTypeSchema,
  /** TRIGGER-узел, запустивший сценарий (`nodeId`); null — ручной запуск всего сценария. */
  triggerNodeId: IdSchema.nullable(),
  priority: z.int(),
  origin: ExecutionOriginContextSchema,
  itemsTotal: counterSchema.nullable(),
  itemsDone: counterSchema,
  itemsFailed: counterSchema,
  itemsSkipped: counterSchema,
  reprocess: z.boolean(),
  queuedAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  error: ErrorBodySchema.nullable(),
});
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;

export const WorkflowRunStepSchema = z.strictObject({
  id: IdSchema,
  workflowRunId: IdSchema,
  /** item триггера — единица прогресса и join. */
  rootItemId: IdSchema,
  itemKey: z.string().min(1),
  itemLabel: z.string(),
  nodeId: IdSchema,
  status: StepStatusSchema,
  attempt: counterSchema,
  inputSnapshotId: IdSchema.nullable(),
  outputSnapshotId: IdSchema.nullable(),
  error: ErrorBodySchema.nullable(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  durationMs: counterSchema.nullable(),
});
export type WorkflowRunStep = z.infer<typeof WorkflowRunStepSchema>;

/** Снапшот входа/выхода шага V3: батч items; `json` в ответе ≤ 16 КБ на item, иначе `truncated`. */
export const ExecutionSnapshotViewSchema = z.strictObject({
  id: IdSchema,
  workflowRunId: IdSchema,
  nodeId: IdSchema,
  items: z.array(INodeExecutionDataSchema),
  truncated: z.boolean(),
  /** Полный сериализованный размер батча (UTF-8). */
  itemsBytes: counterSchema,
  /** V3-13: число items по портам (`items` идут подряд в порядке портов, `main` первым). */
  ports: z.record(z.string(), counterSchema).optional(),
  /** V3-13: снапшот записан движком V2 и прочитан через `fromLegacyPayload`. */
  legacy: z.boolean().optional(),
  createdAt: IsoDateTimeSchema,
});
export type ExecutionSnapshotView = z.infer<typeof ExecutionSnapshotViewSchema>;

export const DeliveryProviderSchema = z.enum([
  'local',
  'gdrive',
  'ui',
  'telegram',
  'whatsapp',
  'device',
]);
export type DeliveryProvider = z.infer<typeof DeliveryProviderSchema>;

/**
 * Квитанция Destination (по одной на item). `verified = true` — только после сверки содержимого
 * в месте доставки (Verify-Before-Delete для MOVE_TO_CLOUD).
 */
export const DeliveryReceiptSchema = z
  .strictObject({
    itemId: IdSchema,
    /** Локальный путь / `gdrive:<fileId>` / messageId. */
    ref: z.string().min(1).max(2048),
    sha256: Sha256HexSchema.optional(),
    verified: z.boolean(),
    provider: DeliveryProviderSchema,
    deliveredAt: IsoDateTimeSchema,
  })
  .refine((r) => !r.verified || r.provider === 'ui' || r.sha256 !== undefined, {
    message: 'verified-квитанция файла должна содержать sha256',
    path: ['sha256'],
  });
export type DeliveryReceipt = z.infer<typeof DeliveryReceiptSchema>;

/** Можно ли удалять исходник после доставки (протокол Verify-Before-Delete). */
export function canDeleteSourceAfter(receipt: DeliveryReceipt, sourceSha256: string): boolean {
  return receipt.verified && receipt.sha256 === sourceSha256;
}
