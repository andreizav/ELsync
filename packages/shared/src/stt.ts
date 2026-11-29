import { z } from 'zod';

/** Лимиты голосового ввода (§8.2, §12): ≤ 25 МБ, ≤ 10 мин (600 с). */
export const STT_MAX_BYTES = 25 * 1024 * 1024;
export const STT_MAX_DURATION_SEC = 600;

export const SttSegmentSchema = z.strictObject({
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  text: z.string(),
});
export type SttSegment = z.infer<typeof SttSegmentSchema>;

export const SttResponseSchema = z.strictObject({
  text: z.string(),
  language: z.string().min(1),
  durationSec: z.number().nonnegative(),
  segments: z.array(SttSegmentSchema).optional(),
});
export type SttResponse = z.infer<typeof SttResponseSchema>;

export const EmbedModeSchema = z.enum(['query', 'passage']);
export type EmbedMode = z.infer<typeof EmbedModeSchema>;

export const EmbedRequestSchema = z.strictObject({
  texts: z.array(z.string().min(1)).min(1).max(64),
  mode: EmbedModeSchema,
});
export type EmbedRequest = z.infer<typeof EmbedRequestSchema>;

export const EmbedResponseSchema = z.strictObject({
  vectors: z.array(z.array(z.number()).length(768)),
  model: z.string().min(1),
  dim: z.literal(768),
});
export type EmbedResponse = z.infer<typeof EmbedResponseSchema>;
