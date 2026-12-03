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
  'instruction_result',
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
    instructionId: IdSchema.optional(),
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

// ── V3: Tier 3 RAG `elsync_rag_v1` (spec §7.3, §9.3) ─────────────────

/** Виды experience V3 (`elsync_experience_v1`); V2-значения — `ExperienceKind` (до V3-25). */
export const ExperienceKindV3Schema = z.enum([
  'workflow_prompt',
  'workflow_architecture',
  'node_description',
  'setting_recipe',
  'alert_resolution',
  'instruction_result',
]);
export type ExperienceKindV3 = z.infer<typeof ExperienceKindV3Schema>;

/** Только сжатые единицы; сырые реплики в Qdrant не индексируются никогда (инвариант 13). */
export const RagKindSchema = z.enum(['rolling_summary', 'key_fact', 'dossier']);
export type RagKind = z.infer<typeof RagKindSchema>;

export const RagSourceKindSchema = z.enum([
  'whatsapp',
  'telegram',
  'chat',
  'webhook',
  'device_log',
]);
export type RagSourceKind = z.infer<typeof RagSourceKindSchema>;

/** Payload точки `elsync_rag_v1`; `raw_entry_ids` — обязательная обратная ссылка в Tier 2. */
export const RagPayloadSchema = z
  .strictObject({
    tenant_id: TenantIdSchema,
    namespace: NamespaceSchema,
    kind: RagKindSchema,
    source_kind: RagSourceKindSchema,
    thread_id: z.string().min(1).optional(),
    contact_id: z.string().min(1).optional(),
    raw_entry_ids: z.array(IdSchema).min(1, 'нужна хотя бы одна ссылка на сырую запись Tier 2'),
    text: z.string().min(1).max(8000),
    fact_type: z.string().min(1).max(64).optional(),
    amount: z.number().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    due_at: IsoDateTimeSchema.optional(),
    period_from: IsoDateTimeSchema,
    period_to: IsoDateTimeSchema,
    lang: z.enum(['ru', 'en']),
    created_at: IsoDateTimeSchema,
  })
  .superRefine((p, ctx) => {
    if (p.kind !== 'key_fact') {
      for (const f of ['fact_type', 'amount', 'currency', 'due_at'] as const) {
        if (p[f] !== undefined) {
          ctx.addIssue({ code: 'custom', message: `${f} допустим только у key_fact`, path: [f] });
        }
      }
    }
    if (p.kind === 'dossier' && p.contact_id === undefined) {
      ctx.addIssue({ code: 'custom', message: 'dossier требует contact_id', path: ['contact_id'] });
    }
    if (Date.parse(p.period_from) > Date.parse(p.period_to)) {
      ctx.addIssue({
        code: 'custom',
        message: 'period_from позже period_to',
        path: ['period_from'],
      });
    }
  });
export type RagPayload = z.infer<typeof RagPayloadSchema>;
