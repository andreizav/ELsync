import { z } from 'zod';
import { STT_MAX_BYTES, STT_MAX_DURATION_SEC } from './constants.js';

export { STT_MAX_BYTES, STT_MAX_DURATION_SEC };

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
