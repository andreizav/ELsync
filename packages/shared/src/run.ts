import { z } from 'zod';
import { ErrorBodySchema } from './api.js';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema, TriggerTypeSchema } from './common.js';
import { OriginContextSchema } from './origin.js';
import {
  FileRefSchema,
  PayloadKindSchema,
  PayloadMetaSchema,
  ProducedBySchema,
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

/** Прогресс запуска («86 / 100»); `perNode` — по `nodeId` (≡ nodeKey). */
export const RunProgressSchema = z.strictObject({
  runId: IdSchema,
  status: RunStatusSchema,
  /** null, пока источник не сообщил общее число items. */
  itemsTotal: counterSchema.nullable(),
  itemsDone: counterSchema,
  itemsFailed: counterSchema,
  perNode: z.record(z.string(), z.strictObject({ done: counterSchema, failed: counterSchema })),
});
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
export type RunView = z.infer<typeof RunViewSchema>;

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
export type RunStepView = z.infer<typeof RunStepViewSchema>;

/** Предел превью `data` снапшота в журнале шагов (сериализованно, UTF-8); больше — усекается. */
export const SNAPSHOT_DATA_PREVIEW_BYTES = 16 * 1024;

/**
 * Снапшот входа/выхода шага для журнала (`GET /runs/:id/snapshots/:snapshotId`).
 * Поля конверта `PipelineDataPayload`; `data` — превью: при `dataTruncated` это строка
 * с началом сериализованного JSON, полный размер — `dataBytes`. Бинарь — только ссылками в `files`.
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
export type PayloadSnapshotView = z.infer<typeof PayloadSnapshotViewSchema>;

export const ConfirmStepDecisionSchema = z.enum(['continue', 'skip', 'abort']);
export type ConfirmStepDecision = z.infer<typeof ConfirmStepDecisionSchema>;

export const ConfirmStepRequestSchema = z.strictObject({
  decision: ConfirmStepDecisionSchema,
});
export type ConfirmStepRequest = z.infer<typeof ConfirmStepRequestSchema>;
