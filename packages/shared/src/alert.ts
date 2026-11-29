import { z } from 'zod';
import { IdSchema } from './common.js';
import { OriginContextSchema } from './origin.js';

export const AlertActionSchema = z.enum(['retry', 'skip_step', 'abort_run']);
export type AlertAction = z.infer<typeof AlertActionSchema>;

export const AlertSeveritySchema = z.enum(['warning', 'error']);
export const AlertStatusSchema = z.enum(['OPEN', 'RESOLVING', 'RESOLVED']);
/** Фаза 1: только 'ui'. */
export const AlertChannelSchema = z.enum(['ui', 'whatsapp', 'telegram']);

/** Свободный ответ → ИИ-резолвер (Фаза 2) → этот JSON; кнопки дают его сразу. */
export const AlertResolutionSchema = z.strictObject({
  action: AlertActionSchema,
  /** Правка config узла для retry. */
  patchConfig: z.record(z.string(), z.unknown()).optional(),
  note: z.string().max(4000).optional(),
  resolvedBy: z.enum(['user_button', 'ai_resolver']),
  model: z.string().min(1).optional(),
});
export type AlertResolution = z.infer<typeof AlertResolutionSchema>;

/**
 * Structured Output ИИ-резолвера (`alert_resolver`, U03): решение по свободному тексту ответа.
 * Применяется так же, как кнопка, — `resolvedBy = 'ai_resolver'`.
 */
export const AlertAiDecisionSchema = z.strictObject({
  action: AlertActionSchema,
  patchConfig: z.record(z.string(), z.unknown()).optional(),
  note: z.string().max(4000).optional(),
});
export type AlertAiDecision = z.infer<typeof AlertAiDecisionSchema>;

export const AlertSchema = z.strictObject({
  id: IdSchema,
  runId: IdSchema,
  stepId: IdSchema,
  routineId: IdSchema,
  /** deviceId/accountId обязательны в тексте уведомления (или «—»). */
  origin: OriginContextSchema,
  severity: AlertSeveritySchema,
  title: z.string().min(1).max(200),
  message: z.string().min(1),
  actions: z.array(AlertActionSchema).min(1),
  allowFreeText: z.boolean(),
  status: AlertStatusSchema,
  resolution: AlertResolutionSchema.optional(),
  channels: z.array(AlertChannelSchema).min(1),
});
export type Alert = z.infer<typeof AlertSchema>;

export const AlertsQuerySchema = z.strictObject({
  status: AlertStatusSchema.optional(),
});
export type AlertsQuery = z.infer<typeof AlertsQuerySchema>;

export const AlertActionRequestSchema = z.strictObject({
  action: AlertActionSchema,
  patchConfig: z.record(z.string(), z.unknown()).optional(),
});
export type AlertActionRequest = z.infer<typeof AlertActionRequestSchema>;

export const AlertReplyRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(4000),
});
export type AlertReplyRequest = z.infer<typeof AlertReplyRequestSchema>;
