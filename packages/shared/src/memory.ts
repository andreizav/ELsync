import { z } from 'zod';
import {
  ElementKeySchema,
  IdSchema,
  IsoDateTimeSchema,
  NamespaceSchema,
  TenantIdSchema,
} from './common.js';
import { AccountIdSchema } from './origin.js';
import { SettingKeySchema } from './settings.js';

export const ExperienceKindSchema = z.enum([
  'routine_prompt',
  'routine_architecture',
  'element_description',
  'setting_recipe',
  'alert_resolution',
]);
export type ExperienceKind = z.infer<typeof ExperienceKindSchema>;

/**
 * Payload точки `elsync_experience_v1` (§7.3). Имена полей — snake_case, как в индексах Qdrant.
 * `tenant_id` обязателен: без него точку не записать и не найти (§7.2).
 */
export const ExperiencePayloadSchema = z.strictObject({
  tenant_id: TenantIdSchema,
  device_id: IdSchema.optional(),
  account_id: AccountIdSchema.optional(),
  namespace: NamespaceSchema,
  kind: ExperienceKindSchema,
  ref: z.strictObject({
    routineId: IdSchema.optional(),
    routineVersionId: IdSchema.optional(),
    elementKey: ElementKeySchema.optional(),
    settingKey: SettingKeySchema.optional(),
  }),
  title: z.string().min(1).max(300),
  /** Текст, который эмбеддится (префикс `passage: ` добавляет ai-worker). */
  text: z.string().min(1),
  /** Для routine_architecture: "gdrive.folder.source → image.grayscale → gdrive.folder.receiver". */
  graph_summary: z.string().min(1).optional(),
  /** Индексируются только опубликованные/успешные. */
  success: z.boolean(),
  lang: z.enum(['ru', 'en']),
  /** ISO; в Qdrant — datetime-индекс (хранится как epoch). */
  created_at: IsoDateTimeSchema,
});
export type ExperiencePayload = z.infer<typeof ExperiencePayloadSchema>;

/** Параметры поиска похожего опыта (`GET /api/v1/memory/experience`, §14.3, §18). */
export const ExperienceSearchQuerySchema = z.strictObject({
  query: z.string().trim().min(1).max(2_000),
  kinds: z.union([ExperienceKindSchema, z.array(ExperienceKindSchema)]).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});
export type ExperienceSearchQuery = z.infer<typeof ExperienceSearchQuerySchema>;

export const ExperienceSearchHitSchema = z.strictObject({
  id: z.string().min(1),
  score: z.number(),
  payload: ExperiencePayloadSchema,
});
export type ExperienceSearchHit = z.infer<typeof ExperienceSearchHitSchema>;

export const ExperienceSearchResponseSchema = z.strictObject({
  hits: z.array(ExperienceSearchHitSchema),
  mode: z.enum(['vector', 'fallback']),
});
export type ExperienceSearchResponse = z.infer<typeof ExperienceSearchResponseSchema>;
