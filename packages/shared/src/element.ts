import { z } from 'zod';
import {
  ElementKeySchema,
  IdSchema,
  JsonSchemaSchema,
  LocalizedTextSchema,
  SemverSchema,
} from './common.js';
import {
  FileRefSchema,
  PayloadKindSchema,
  PayloadMetaSchema,
  PipelineDataPayloadSchema,
  type PayloadKind,
} from './payload.js';
import { NodePortSchema, TriggerActivationModeSchema } from './ports.js';
import { SettingKeySchema } from './settings.js';

/** @deprecated V2 — используйте `NodeKindSchema` (V3, снимается в V3-28). */
export const ElementKindSchema = z.enum(['SOURCE', 'MANIPULATOR', 'RECEIVER']);
/** @deprecated V2 — используйте `NodeKind` (V3, снимается в V3-28). */
export type ElementKind = z.infer<typeof ElementKindSchema>;

export const LifecycleStatusSchema = z.enum(['DRAFT', 'DEMO', 'PUBLISHED', 'ARCHIVED']);
export type LifecycleStatus = z.infer<typeof LifecycleStatusSchema>;

export const ExecutionModelSchema = z.enum(['sync', 'async_job']);
export type ExecutionModel = z.infer<typeof ExecutionModelSchema>;

/**
 * Где доступен элемент вне графа (§3.2.1, §1.11): `api` — `POST /elements/:key/invoke`,
 * `mcp` — инструмент `element__<key>` общего шлюза и `elsync-mcp --element <key>`.
 * По V2 внешняя публикация строго opt-in (по умолчанию `{ api: false, mcp: false, scopes: [] }`).
 * @deprecated V2 — используйте `NodeExposureSchema` (V3, снимается в V3-28).
 */
export const ElementExposureSchema = z.strictObject({
  api: z.boolean(),
  mcp: z.boolean(),
  mcpToolName: z.string().optional(),
  scopes: z.array(z.string()).default([]),
});
/** @deprecated V2 — используйте `NodeExposure` (V3, снимается в V3-28). */
export type ElementExposure = z.infer<typeof ElementExposureSchema>;

const EXPOSURE_OFF: ElementExposure = { api: false, mcp: false, scopes: [] };
const MANIPULATOR_EXPOSURE_DEFAULT: ElementExposure = { api: false, mcp: false, scopes: [] };

/**
 * Манифест элемента каталога (§3.2). Рантайм-интерфейсы обработчиков (`ElementContext`,
 * `SourceHandler` …) зависят от Node (Buffer, потоки, AbortSignal) и живут в
 * `apps/server/src/elements/element-handler.ts` — этот пакет общий с браузером.
 * @deprecated V2 — используйте `NodeManifestSchema` (V3, снимается в V3-28).
 */
export const ElementManifestSchema = z
  .strictObject({
    key: ElementKeySchema,
    version: SemverSchema,
    kind: ElementKindSchema,
    name: LocalizedTextSchema,
    description: LocalizedTextSchema,
    /** Для SOURCE — []. */
    inputKinds: z.array(PayloadKindSchema),
    /** Для RECEIVER — []. */
    outputKinds: z.array(PayloadKindSchema),
    /** JSON Schema настроек узла (генерируется из Zod) — UI строит форму. */
    configSchema: JsonSchemaSchema,
    /** Ключи SettingDefinition с type = 'secret'. */
    requiredSecrets: z.array(SettingKeySchema).optional(),
    /** SOURCE умеет реактивный триггер. */
    supportsWatch: z.boolean().optional(),
    /** Только RECEIVER. */
    preserveIncomingKindDefault: z.boolean().optional(),
    /**
     * Только MANIPULATOR: JSON Schema аргумента `input` при вызове через API/MCP. Не задана —
     * действует общая схема `ElementInvokeInput` с `kind` из `inputKinds` (§3.2.1).
     */
    inputSchema: JsonSchemaSchema.optional(),
    /** Только MANIPULATOR: JSON Schema `data` результата; не задана — `PipelineDataPayload`. */
    outputSchema: JsonSchemaSchema.optional(),
    /** Декларативное описание виджета Уровня 1: форма, превью, стриминг-блок. */
    uiSchema: JsonSchemaSchema.optional(),
    /** Модель исполнения: sync (по умолчанию) или async_job. */
    executionModel: ExecutionModelSchema.default('sync'),
    /** Не задано — значение по умолчанию для вида (`elementExposure`, по V2 строго opt-in false). */
    exposure: ElementExposureSchema.optional(),
    /**
     * V3-14: именованные порты MANIPULATOR (If — `true/false`, Merge — входы `0/1`).
     * Не заданы — `main`. У SOURCE входов и у RECEIVER выходов нет по определению.
     */
    inputPorts: z.array(NodePortSchema).min(1).optional(),
    outputPorts: z.array(NodePortSchema).min(1).optional(),
    /** V3-15: режимы активации SOURCE; не заданы — по `supportsWatch`. */
    activationModes: z.array(TriggerActivationModeSchema).min(1).optional(),
  })
  .superRefine((manifest, ctx) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    const { kind, inputKinds, outputKinds } = manifest;

    if (kind === 'SOURCE' && inputKinds.length > 0)
      issue('у SOURCE inputKinds = []', ['inputKinds']);
    if (kind !== 'SOURCE' && inputKinds.length === 0)
      issue(`у ${kind} нужен хотя бы один inputKind`, ['inputKinds']);
    if (kind === 'RECEIVER' && outputKinds.length > 0)
      issue('у RECEIVER outputKinds = []', ['outputKinds']);
    if (kind !== 'RECEIVER' && outputKinds.length === 0)
      issue(`у ${kind} нужен хотя бы один outputKind`, ['outputKinds']);
    if (hasDuplicates(inputKinds)) issue('inputKinds не должны повторяться', ['inputKinds']);
    if (hasDuplicates(outputKinds)) issue('outputKinds не должны повторяться', ['outputKinds']);

    if (manifest.supportsWatch !== undefined && kind !== 'SOURCE') {
      issue('supportsWatch допустим только у SOURCE', ['supportsWatch']);
    }
    if (manifest.preserveIncomingKindDefault !== undefined && kind !== 'RECEIVER') {
      issue('preserveIncomingKindDefault допустим только у RECEIVER', [
        'preserveIncomingKindDefault',
      ]);
    }
    if (kind !== 'MANIPULATOR') {
      for (const field of ['inputPorts', 'outputPorts'] as const) {
        if (manifest[field] !== undefined)
          issue(`${field} допустимы только у MANIPULATOR`, [field]);
      }
    }
    for (const field of ['inputPorts', 'outputPorts'] as const) {
      const names = manifest[field]?.map((p) => p.name) ?? [];
      if (new Set(names).size !== names.length)
        issue(`${field}: имена портов повторяются`, [field]);
    }
    if (manifest.activationModes !== undefined && kind !== 'SOURCE') {
      issue('activationModes допустимы только у SOURCE', ['activationModes']);
    }
    if (kind !== 'MANIPULATOR') {
      for (const field of ['inputSchema', 'outputSchema'] as const) {
        if (manifest[field] !== undefined) issue(`${field} допустим только у MANIPULATOR`, [field]);
      }
      if (manifest.exposure?.api === true || manifest.exposure?.mcp === true) {
        issue('вне графа (api/mcp) вызываются только MANIPULATOR', ['exposure']);
      }
    }
  });
/** @deprecated V2 — используйте `NodeManifest` (V3, снимается в V3-28). */
export type ElementManifest = z.infer<typeof ElementManifestSchema>;
export type ElementManifestInput = z.input<typeof ElementManifestSchema>;

/** Фактическая доступность элемента вне графа с учётом значения по умолчанию для вида. */
export function elementExposure(
  manifest: Pick<ElementManifest, 'kind' | 'exposure'>,
): ElementExposure {
  if (manifest.kind !== 'MANIPULATOR') return { ...EXPOSURE_OFF };
  if (!manifest.exposure) return { ...MANIPULATOR_EXPOSURE_DEFAULT };
  return {
    api: manifest.exposure.api,
    mcp: manifest.exposure.mcp,
    ...(manifest.exposure.mcpToolName !== undefined && {
      mcpToolName: manifest.exposure.mcpToolName,
    }),
    scopes: manifest.exposure.scopes ?? [],
  };
}

/**
 * Имя MCP-инструмента элемента в общем шлюзе (§10.3): `image.grayscale` → `element__image_grayscale`.
 * В именах MCP-инструментов точка недопустима; `_` в ключах элементов не встречается, поэтому
 * замена `.` → `_` однозначна. При указании `customName` возвращается оно.
 */
export function elementMcpToolName(key: string, customName?: string): string {
  if (customName && customName.trim().length > 0) {
    return customName.trim();
  }
  return `element__${ElementKeySchema.parse(key).replaceAll('.', '_')}`;
}

// ── Вызов элемента вне графа: REST `invoke` и MCP (§3.2.1) ──────────

/**
 * Входные данные вызова без служебных полей конверта: `payloadId`, `origin`, `itemKey`, `lineage`
 * и `producedBy` сервер проставляет сам, после чего проверяет результат `PipelineDataPayloadSchema`.
 */
export const ElementInvokeInputSchema = z.strictObject({
  kind: PayloadKindSchema,
  data: z.unknown().optional(),
  /** Бинарь — только ссылками `file://` внутри `ELSYNC_ARTIFACTS_DIR`. */
  files: z.array(FileRefSchema).optional(),
  meta: PayloadMetaSchema.optional(),
});
export type ElementInvokeInput = z.infer<typeof ElementInvokeInputSchema>;

/** `POST /elements/:key/invoke` (T04) и аргументы MCP-инструмента `element__<key>` (T08b). */
export const ElementInvokeRequestSchema = z.strictObject({
  /** Не задана — последняя опубликованная версия. */
  version: SemverSchema.optional(),
  /** Проверяется `configSchema` элемента. */
  config: z.unknown(),
  input: ElementInvokeInputSchema,
});
export type ElementInvokeRequest = z.infer<typeof ElementInvokeRequestSchema>;

export const ElementInvokeResponseSchema = z.strictObject({
  /** id вызова: `origin.runId` результатов, `TokenUsage` и `AuditLog`. */
  invocationId: IdSchema,
  element: z.strictObject({ key: ElementKeySchema, version: SemverSchema }),
  /** Результат `process()`; одиночный payload приводится к массиву. */
  outputs: z.array(PipelineDataPayloadSchema).min(1),
  durationMs: z.int().nonnegative(),
});
export type ElementInvokeResponse = z.infer<typeof ElementInvokeResponseSchema>;

/** Ответ `POST /api/v1/artifacts/upload` для безопасной загрузки артефактов вне графа (§1.11). */
export const ArtifactUploadResponseSchema = z.strictObject({
  artifactId: IdSchema,
  sizeBytes: z.number().int().nonnegative(),
  mimeType: z.string(),
});
export type ArtifactUploadResponse = z.infer<typeof ArtifactUploadResponseSchema>;

/** Статус асинхронной задачи вызова манипулятора (`executionModel: 'async_job'`). */
export const ManipulatorJobStatusSchema = z.strictObject({
  jobId: IdSchema,
  status: z.enum(['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED']),
  error: z.unknown().optional(),
});
export type ManipulatorJobStatus = z.infer<typeof ManipulatorJobStatusSchema>;

export const ElementCatalogOriginSchema = z.enum(['BUILTIN', 'GENERATED']);
export type ElementCatalogOrigin = z.infer<typeof ElementCatalogOriginSchema>;

/**
 * Элемент каталога в ответе `GET /elements` и `GET /elements/:key/versions/:version`.
 * @deprecated V2 — используйте `NodeCatalogItemSchema` (V3, снимается в V3-28).
 */
export const ElementCatalogItemSchema = z.strictObject({
  manifest: ElementManifestSchema,
  status: LifecycleStatusSchema,
  origin: ElementCatalogOriginSchema,
});
/** @deprecated V2 — используйте `NodeCatalogItem` (V3, снимается в V3-28). */
export type ElementCatalogItem = z.infer<typeof ElementCatalogItemSchema>;

export const ElementsQuerySchema = z.strictObject({
  kind: ElementKindSchema.optional(),
  status: LifecycleStatusSchema.optional(),
});
export type ElementsQuery = z.infer<typeof ElementsQuerySchema>;

function hasDuplicates(kinds: readonly PayloadKind[]): boolean {
  return new Set(kinds).size !== kinds.length;
}
