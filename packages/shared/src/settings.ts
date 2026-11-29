import { z } from 'zod';
import { IdSchema, LocalizedTextSchema } from './common.js';

/** Ключ настройки: `google.oauth.clientId`, `telegram.botToken`. */
export const SettingKeySchema = z
  .string()
  .max(128)
  .regex(/^[a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+)*$/, 'ключ настройки вида google.oauth.clientId');

export const SettingTypeSchema = z.enum([
  'string',
  'secret',
  'number',
  'boolean',
  'select',
  'json',
]);
export type SettingType = z.infer<typeof SettingTypeSchema>;

/** Происхождение определения (≡ Prisma `ElementOrigin`): встроенное или созданное агентом. */
export const DefinitionOriginSchema = z.enum(['BUILTIN', 'GENERATED']);
export type DefinitionOrigin = z.infer<typeof DefinitionOriginSchema>;

/**
 * Декларативное поле настроек (§3.5). Источник — `config/settings/definitions/<key>.json`;
 * в БД попадает через seed (BUILTIN) или публикацию (GENERATED).
 */
export const SettingDefinitionSchema = z
  .strictObject({
    key: SettingKeySchema,
    group: z.string().min(1).max(64),
    label: LocalizedTextSchema,
    help: LocalizedTextSchema.optional(),
    type: SettingTypeSchema,
    options: z.array(z.string().min(1)).optional(),
    required: z.boolean(),
    origin: DefinitionOriginSchema,
  })
  .superRefine((def, ctx) => {
    if (def.type === 'select') {
      const options = def.options ?? [];
      if (options.length === 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'type=select требует непустой options',
          path: ['options'],
        });
      } else if (new Set(options).size !== options.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'options не должны повторяться',
          path: ['options'],
        });
      }
    } else if (def.options !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'options допустимы только для type=select',
        path: ['options'],
      });
    }
  });
export type SettingDefinition = z.infer<typeof SettingDefinitionSchema>;

// ── ИИ-провайдеры и профили моделей (§11) ───────────────────────────

export const ProviderTypeSchema = z.enum(['ANTHROPIC', 'GEMINI', 'OLLAMA', 'OPENAI_COMPAT']);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const ModelPurposeSchema = z.enum([
  'routine_build',
  'element_runtime',
  'alert_resolver',
  'stt_postprocess',
]);
export type ModelPurpose = z.infer<typeof ModelPurposeSchema>;

/** Ссылка на модель провайдера; `modelId` берётся только из списка провайдера (§11.2). */
export const ModelRefSchema = z.strictObject({
  providerId: IdSchema,
  modelId: z.string().min(1).max(200),
  effort: z.string().min(1).max(32).optional(),
});
export type ModelRef = z.infer<typeof ModelRefSchema>;

/** Профиль назначения. Пустой профиль: `primary = null`, `fallbacks = []` — модель не выбрана. */
export const ModelProfileSchema = z.strictObject({
  purpose: ModelPurposeSchema,
  primary: ModelRefSchema.nullable(),
  fallbacks: z.array(ModelRefSchema),
});
export type ModelProfile = z.infer<typeof ModelProfileSchema>;
