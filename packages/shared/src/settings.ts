import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, LocalizedTextSchema } from './common.js';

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

// ── Секреты в API (§13.2): значение наружу не отдаётся никогда ───────

export const SECRET_MASK = '••••';

/** `••••1234`; без last4 (короткий секрет) — только `••••`. */
export function maskSecret(last4: string | null | undefined): string {
  return last4 ? `${SECRET_MASK}${last4}` : SECRET_MASK;
}

/** Что API знает о секрете: id, подпись, последние 4 символа, время изменения. */
export const SecretMetaSchema = z.strictObject({
  secretId: IdSchema,
  label: z.string().min(1),
  /** null — секрет короче 12 символов: показывать хвост небезопасно. */
  last4: z.string().length(4).nullable(),
  masked: z.string().startsWith(SECRET_MASK),
  updatedAt: IsoDateTimeSchema,
});
export type SecretMeta = z.infer<typeof SecretMetaSchema>;

/** Значение секрета во входящем запросе (ключ API, токен); пробелы по краям отбрасываются. */
export const SecretInputSchema = z.string().trim().min(1).max(16_384);

// ── Значения настроек (§8.2: GET /settings/values, PUT /settings/values/:key) ──

/** Схема значения для конкретного определения (сервер и форма UI). */
export function settingValueSchema(definition: {
  type: SettingType;
  options?: readonly string[] | undefined;
}): z.ZodType {
  switch (definition.type) {
    case 'string':
      return z.string().max(10_000);
    case 'secret':
      return SecretInputSchema;
    case 'number':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'select': {
      const [first, ...rest] = definition.options ?? [];
      return first === undefined ? z.never() : z.enum([first, ...rest]);
    }
    case 'json':
      return z.json();
  }
}

/** Тело `PUT /settings/values/:key`; `null` — сбросить значение (секрет удаляется). */
export const PutSettingValueRequestSchema = z.strictObject({ value: z.json().nullable() });
export type PutSettingValueRequest = z.infer<typeof PutSettingValueRequestSchema>;

export const SettingValueViewSchema = z.strictObject({
  key: SettingKeySchema,
  type: SettingTypeSchema,
  isSet: z.boolean(),
  /** Значение не-секретной настройки; у секрета и незаданной настройки — null. */
  value: z.json().nullable(),
  /** Только type = 'secret'. */
  secret: SecretMetaSchema.nullable(),
  updatedAt: IsoDateTimeSchema.nullable(),
});
export type SettingValueView = z.infer<typeof SettingValueViewSchema>;

// ── ИИ-провайдеры и профили моделей (§11) ───────────────────────────

export const ProviderTypeSchema = z.enum([
  'ANTHROPIC',
  'GEMINI',
  'OLLAMA',
  'OPENAI_COMPAT',
  'LM_STUDIO',
]);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

/** Что обязательно для провайдера: облачным — ключ, локальным/совместимым — адрес. */
export const PROVIDER_REQUIREMENTS = {
  ANTHROPIC: { apiKey: true, baseUrl: false },
  GEMINI: { apiKey: true, baseUrl: false },
  OLLAMA: { apiKey: false, baseUrl: true },
  OPENAI_COMPAT: { apiKey: false, baseUrl: true },
  LM_STUDIO: { apiKey: false, baseUrl: true },
} as const satisfies Record<ProviderType, { apiKey: boolean; baseUrl: boolean }>;

export const MAGNITUDE_DEFAULT_BASE_URL = 'http://127.0.0.1:10100/inference/v1';
export const MAGNITUDE_DEFAULT_MODEL_ID = 'Qwen3.8 Flash Next';

/**
 * Нормализует Base URL для локального сервера Magnitude (OpenAI-compatible `/inference/v1`).
 * Поддерживает `127.0.0.1:10100`, `localhost:10100`, `host.docker.internal:10100`,
 * а также legacy-адреса LM Studio (`:1234`) и произвольные OpenAI-compatible URL.
 */
export function normalizeMagnitudeBaseUrl(rawUrl?: string | null): string {
  let url = (rawUrl ?? '').trim();
  if (!url) return MAGNITUDE_DEFAULT_BASE_URL;
  if (!/^https?:\/\//i.test(url)) {
    url = `http://${url}`;
  }
  url = url.replace(/\/+$/, '');
  const magnitudeRoot = /^(https?:\/\/[^/]+:10100)(?:\/(?:inference(?:\/v1)?|v1))?$/i.exec(url);
  if (magnitudeRoot?.[1]) {
    return `${magnitudeRoot[1]}/inference/v1`;
  }
  if (!url.endsWith('/v1')) {
    url = `${url}/v1`;
  }
  return url;
}

/** Алиас провайдера (`magnitude` / `lm_studio` / `lm-studio` → `LM_STUDIO`) для обратной совместимости с БД. */
export function normalizeProviderTypeAlias(raw: string): ProviderType | null {
  const key = raw.trim().toUpperCase().replace(/-/g, '_');
  if (key === 'MAGNITUDE' || key === 'LM_STUDIO') return 'LM_STUDIO';
  const parsed = ProviderTypeSchema.safeParse(key);
  return parsed.success ? parsed.data : null;
}

/** Нормализует Base URL для legacy LM Studio (защита от дублей /v1, слэшей и дефолт http://localhost:1234/v1). */
export function normalizeLmStudioBaseUrl(rawUrl?: string | null): string {
  let url = (rawUrl ?? '').trim();
  if (!url) return 'http://localhost:1234/v1';
  if (!/^https?:\/\//i.test(url)) {
    url = `http://${url}`;
  }
  url = url.replace(/\/+$/, '');
  if (!url.endsWith('/v1')) {
    url = `${url}/v1`;
  }
  return url;
}

export const LmStudioCapabilitiesSchema = z.strictObject({
  streaming: z.boolean().default(true),
  toolCalling: z.boolean().default(true),
  structuredOutputs: z.boolean().default(true),
});
export type LmStudioCapabilities = z.infer<typeof LmStudioCapabilitiesSchema>;
export const MagnitudeCapabilitiesSchema = LmStudioCapabilitiesSchema;
export type MagnitudeCapabilities = LmStudioCapabilities;

export const LmStudioRoleAssignmentsSchema = z.strictObject({
  tier1Subagent: z.boolean().default(true),
  alertResolver: z.boolean().default(true),
  fallbackProvider: z.boolean().default(true),
});
export type LmStudioRoleAssignments = z.infer<typeof LmStudioRoleAssignmentsSchema>;
export const MagnitudeRoleAssignmentsSchema = LmStudioRoleAssignmentsSchema;
export type MagnitudeRoleAssignments = LmStudioRoleAssignments;

export const LmStudioConfigSchema = z.strictObject({
  defaultModelId: z.string().optional(),
  contextLength: z.number().int().positive().default(32768).optional(),
  temperature: z.number().min(0).max(2).default(0.7).optional(),
  capabilities: LmStudioCapabilitiesSchema.default({
    streaming: true,
    toolCalling: true,
    structuredOutputs: true,
  }).optional(),
  roleAssignments: LmStudioRoleAssignmentsSchema.default({
    tier1Subagent: true,
    alertResolver: true,
    fallbackProvider: true,
  }).optional(),
});
export type LmStudioConfig = z.infer<typeof LmStudioConfigSchema>;
export const MagnitudeConfigSchema = LmStudioConfigSchema;
export type MagnitudeConfig = LmStudioConfig;

export const TestMagnitudeRequestSchema = z.strictObject({
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
});
export type TestMagnitudeRequest = z.infer<typeof TestMagnitudeRequestSchema>;

export const DiscoveredModelSchema = z.strictObject({
  id: z.string(),
  ownedBy: z.string().optional(),
  displayName: z.string().optional(),
  /** V3-11b: окно контекста, если сервер его сообщает. */
  contextWindow: z.int().positive().optional(),
});
export type DiscoveredModel = z.infer<typeof DiscoveredModelSchema>;

export const TestProviderConnectionResponseSchema = z.strictObject({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative().optional(),
  models: z.array(DiscoveredModelSchema),
  error: z.string().optional(),
});
export type TestProviderConnectionResponse = z.infer<typeof TestProviderConnectionResponseSchema>;

export const TestProviderRequestSchema = z.strictObject({
  type: ProviderTypeSchema,
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
});
export type TestProviderRequest = z.infer<typeof TestProviderRequestSchema>;

/** Локальный сервер моделей, найденный на стандартном адресе (LM Studio :1234, Ollama :11434). */
export const LocalProviderDiscoverySchema = z.strictObject({
  type: z.enum(['LM_STUDIO', 'OLLAMA']),
  /** Адрес, который можно сохранить как `baseUrl` провайдера. */
  baseUrl: z.string(),
  reachable: z.boolean(),
  models: z.array(DiscoveredModelSchema),
  /** Уже подключённый провайдер этого типа (тогда предлагать подключение не нужно). */
  configuredProviderId: IdSchema.nullable(),
  error: z.string().optional(),
});
export type LocalProviderDiscovery = z.infer<typeof LocalProviderDiscoverySchema>;

export const AvailableModelOptionSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  providerId: IdSchema,
  providerType: ProviderTypeSchema,
  providerName: z.string(),
  modelId: z.string(),
  isLocal: z.boolean(),
  badge: z.string().optional(),
});
export type AvailableModelOption = z.infer<typeof AvailableModelOptionSchema>;

/** Нарушения требований провайдера (для создания и для итогового состояния после PATCH). */
export function providerConfigIssues(
  type: ProviderType,
  state: { hasApiKey: boolean; baseUrl: string | null | undefined },
): { field: 'apiKey' | 'baseUrl'; message: string }[] {
  const required = PROVIDER_REQUIREMENTS[type];
  const issues: { field: 'apiKey' | 'baseUrl'; message: string }[] = [];
  if (required.apiKey && !state.hasApiKey) {
    issues.push({ field: 'apiKey', message: `провайдеру ${type} нужен ключ API` });
  }
  if (required.baseUrl && !state.baseUrl) {
    issues.push({ field: 'baseUrl', message: `провайдеру ${type} нужен baseUrl` });
  }
  return issues;
}

/** http(s)-адрес без логина/пароля в URL: учётные данные — только секретом. */
export const ProviderBaseUrlSchema = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine(
    (value) => !/^https?:\/\/[^/?#]*@/i.test(value),
    'учётные данные в URL запрещены — используйте apiKey',
  );

const ProviderNameSchema = z.string().trim().min(1).max(100);

/** Провайдер в ответах API: ключ — только метаданными секрета. */
export const AiProviderSchema = z.strictObject({
  id: IdSchema,
  type: ProviderTypeSchema,
  name: ProviderNameSchema,
  baseUrl: z.string().nullable(),
  enabled: z.boolean(),
  apiKey: SecretMetaSchema.nullable(),
  lastCheckAt: IsoDateTimeSchema.nullable(),
  lastCheckOk: z.boolean().nullable(),
  config: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const CreateAiProviderRequestSchema = z
  .strictObject({
    type: ProviderTypeSchema,
    name: ProviderNameSchema,
    baseUrl: ProviderBaseUrlSchema.optional(),
    apiKey: SecretInputSchema.optional(),
    enabled: z.boolean().default(true),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((request, ctx) => {
    const issues = providerConfigIssues(request.type, {
      hasApiKey: request.apiKey !== undefined,
      baseUrl: request.baseUrl,
    });
    for (const { field, message } of issues) {
      ctx.addIssue({ code: 'custom', message, path: [field] });
    }
  });
export type CreateAiProviderRequest = z.infer<typeof CreateAiProviderRequestSchema>;

/** `null` у `baseUrl`/`apiKey` — удалить значение (если тип провайдера это допускает). */
export const UpdateAiProviderRequestSchema = z
  .strictObject({
    name: ProviderNameSchema.optional(),
    baseUrl: ProviderBaseUrlSchema.nullable().optional(),
    apiKey: SecretInputSchema.nullable().optional(),
    enabled: z.boolean().optional(),
    config: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: 'нужно хотя бы одно поле',
  });
export type UpdateAiProviderRequest = z.infer<typeof UpdateAiProviderRequestSchema>;

export const ModelPurposeSchema = z.enum([
  'routine_build',
  'element_runtime',
  'alert_resolver',
  'stt_postprocess',
  /** V3-18: Tier 1 (локальная модель, $0) — `rollingSummary` чата и другие сводки. */
  'subagent_tier1',
  /** V3-19: Tier 2 (быстрая облачная — Gemini Flash / Claude Haiku) — эскалация субагентов. */
  'subagent_tier2',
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

export const PutModelProfileRequestSchema = z.strictObject({
  primary: ModelRefSchema.nullable(),
  fallbacks: z.array(ModelRefSchema).default([]),
});
export type PutModelProfileRequest = z.infer<typeof PutModelProfileRequestSchema>;

export const ProviderModelInfoSchema = z.strictObject({
  id: z.string().min(1).max(200),
  displayName: z.string().min(1).max(200).optional(),
  /** V3-11b: окно контекста в токенах, если провайдер его сообщает (LM Studio, Gemini…). */
  contextWindow: z.int().positive().optional(),
});
export type ProviderModelInfo = z.infer<typeof ProviderModelInfoSchema>;

export const ProviderCheckResponseSchema = z.strictObject({
  ok: z.boolean(),
  checkedAt: IsoDateTimeSchema,
  message: z.string().optional(),
  provider: AiProviderSchema,
});
export type ProviderCheckResponse = z.infer<typeof ProviderCheckResponseSchema>;

export const ModelPriceViewSchema = z.strictObject({
  id: IdSchema,
  provider: ProviderTypeSchema,
  modelId: z.string().min(1).max(200),
  inputPerMTok: z.number().nonnegative(),
  outputPerMTok: z.number().nonnegative(),
  cacheReadPerMTok: z.number().nonnegative().nullable(),
  cacheWritePerMTok: z.number().nonnegative().nullable(),
  validFrom: IsoDateTimeSchema,
});
export type ModelPriceView = z.infer<typeof ModelPriceViewSchema>;

export const PutModelPriceRequestSchema = z.strictObject({
  inputPerMTok: z.number().nonnegative(),
  outputPerMTok: z.number().nonnegative(),
  cacheReadPerMTok: z.number().nonnegative().nullable().optional(),
  cacheWritePerMTok: z.number().nonnegative().nullable().optional(),
});
export type PutModelPriceRequest = z.infer<typeof PutModelPriceRequestSchema>;

export const UsageGroupBySchema = z.enum(['provider', 'model', 'routine', 'day']);
export type UsageGroupBy = z.infer<typeof UsageGroupBySchema>;

export const UsageSummaryQuerySchema = z.strictObject({
  from: IsoDateTimeSchema.optional(),
  to: IsoDateTimeSchema.optional(),
  groupBy: UsageGroupBySchema.default('provider'),
});
export type UsageSummaryQuery = z.infer<typeof UsageSummaryQuerySchema>;

export const UsageBucketSchema = z.strictObject({
  key: z.string(),
  calls: z.int().nonnegative(),
  inputTokens: z.int().nonnegative(),
  outputTokens: z.int().nonnegative(),
  cacheReadTokens: z.int().nonnegative(),
  cacheWriteTokens: z.int().nonnegative(),
  costUsd: z.number().nonnegative().nullable(),
  unknownCostCalls: z.int().nonnegative(),
});
export type UsageBucket = z.infer<typeof UsageBucketSchema>;

export const UsageSummaryResponseSchema = z.strictObject({
  groupBy: UsageGroupBySchema,
  totalInputTokens: z.int().nonnegative(),
  totalOutputTokens: z.int().nonnegative(),
  totalCacheReadTokens: z.int().nonnegative(),
  totalCacheWriteTokens: z.int().nonnegative(),
  totalCostUsd: z.number().nonnegative().nullable(),
  unknownCostCalls: z.int().nonnegative(),
  buckets: z.array(UsageBucketSchema),
});
export type UsageSummaryResponse = z.infer<typeof UsageSummaryResponseSchema>;
