import { z } from 'zod';
import { IdSchema } from './common.js';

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
