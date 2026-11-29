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
