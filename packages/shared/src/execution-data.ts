import { z } from 'zod';
import {
  ElementKeySchema,
  IdSchema,
  IsoDateTimeSchema,
  NamespaceSchema,
  SemverSchema,
  TenantIdSchema,
} from './common.js';
import {
  AccountIdSchema,
  SourceTypeSchema,
  type OriginContext,
  type SourceType,
} from './origin.js';
import {
  PayloadKindSchema,
  PayloadMetaSchema,
  Sha256HexSchema,
  utf8ByteLength,
  type FileRef,
  type PipelineDataPayload,
} from './payload.js';

/**
 * ExecutionData V3 (spec §3.2): узлы обмениваются батчами `INodeExecutionData[]`.
 * Заменяет `PipelineDataPayload` (V2); чтение снапшотов V2 — `fromLegacyPayload`/`toLegacyPayload`.
 */

/** Предел сериализованного `json` одного item (UTF-8). Больше — только файлом в `binary`. */
export const INLINE_JSON_LIMIT_BYTES = 256 * 1024;
/** Код ошибки превышения лимита `json` (в Zod-issue — `params.code`). */
export const EXECUTION_DATA_TOO_LARGE = 'EXECUTION_DATA_TOO_LARGE';

/** Семантический вид item (для `preserveIncomingKind` и UI). */
export const ItemKindSchema = PayloadKindSchema;
export type ItemKind = z.infer<typeof ItemKindSchema>;

/**
 * Тип триггера в `OriginContext` V3. `calendar` и `event` — переходные значения V2
 * (`calendar` живёт до V3-28, `event` — канал `TriggerActivation.mode = 'event'`).
 */
export const ExecutionTriggerTypeSchema = z.enum([
  'manual',
  'schedule',
  'file_watch',
  'drive_changes',
  'webhook',
  'chat_command',
  'messenger',
  'device',
  'api',
  'mcp',
  'event',
  'calendar',
]);
export type ExecutionTriggerType = z.infer<typeof ExecutionTriggerTypeSchema>;

/**
 * `OriginContext` V3 (spec §3.1): `workflowRunId` вместо `runId`, `triggerType` вместо `sourceType`.
 * Живёт под этим именем, пока сервер на V2-`OriginContext` (переименование — V3-06).
 */
export const ExecutionOriginContextSchema = z.strictObject({
  tenantId: TenantIdSchema,
  namespace: NamespaceSchema,
  /** Для api/mcp — invocationId. */
  workflowRunId: IdSchema,
  triggerType: ExecutionTriggerTypeSchema,
  triggeredAt: IsoDateTimeSchema,
  deviceId: IdSchema.optional(),
  accountId: AccountIdSchema.optional(),
  userId: IdSchema.optional(),
});
export type ExecutionOriginContext = z.infer<typeof ExecutionOriginContextSchema>;

/** Абсолютный `file:///…` без `..`, `\`, NUL и пустых сегментов. Проверка каталога — `isArtifactUriInside`. */
export const ArtifactUriSchema = z
  .string()
  .max(4096)
  .startsWith('file:///', 'тяжёлые данные — только ссылкой file:/// (абсолютный путь)')
  .refine((uri) => artifactPath(uri) !== null, {
    message: 'file:// без «..», «\\», NUL и пустых сегментов пути',
  });

/** Ссылка на бинарь в `ELSYNC_ARTIFACTS_DIR` (spec §3.2). */
export const IBinaryFileRefSchema = z.strictObject({
  uri: ArtifactUriSchema,
  mimeType: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/, 'MIME вида type/subtype'),
  fileName: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^/\\\0]+$/, 'имя файла без разделителей пути'),
  sizeBytes: z.int().nonnegative(),
  sha256: Sha256HexSchema,
  remote: z
    .strictObject({
      provider: z.literal('gdrive'),
      fileId: z.string().min(1),
      parents: z.array(z.string().min(1)).optional(),
    })
    .optional(),
});
export type IBinaryFileRef = z.infer<typeof IBinaryFileRefSchema>;

export const ExecutionProducedBySchema = z.strictObject({
  nodeId: IdSchema,
  nodeKey: ElementKeySchema,
  nodeVersion: SemverSchema,
});
export type ExecutionProducedBy = z.infer<typeof ExecutionProducedBySchema>;

/** Форма `data` V2 — чтобы `toLegacyPayload(fromLegacyPayload(p))` восстанавливал её без потерь. */
export const LegacyDataShapeSchema = z.enum(['none', 'string', 'object', 'array', 'scalar']);
export type LegacyDataShape = z.infer<typeof LegacyDataShapeSchema>;

export const ExecutionItemMetaSchema = z.strictObject({
  /** uuid v7 */
  itemId: IdSchema,
  /** SHA-256 ключ идемпотентности (§5.3). */
  itemKey: z.string().min(1),
  /** item триггера, от которого произошёл этот item (единица прогресса и join). */
  rootItemId: IdSchema,
  kind: ItemKindSchema.optional(),
  origin: ExecutionOriginContextSchema,
  /** itemId предков в рамках workflowRunId (от триггера к текущему). */
  lineage: z.array(IdSchema),
  producedBy: ExecutionProducedBySchema.optional(),
  /** Произвольные метки узлов (V2 `PayloadMeta`). */
  labels: PayloadMetaSchema.optional(),
  /** Только для items, прочитанных из V2 (`fromLegacyPayload`); удаляется в V3-28. */
  legacy: z
    .strictObject({
      dataShape: LegacyDataShapeSchema,
      sourceType: SourceTypeSchema,
      createdAt: IsoDateTimeSchema,
    })
    .optional(),
});
export type ExecutionItemMeta = z.infer<typeof ExecutionItemMetaSchema>;

/** Имя свойства бинаря: `data`, `file0`, `thumbnail`… */
export const BinaryPropertySchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'имя свойства binary — идентификатор');

const JsonObjectSchema = z.record(z.string(), z.unknown()).superRefine((json, ctx) => {
  const size = jsonByteSize(json);
  if (size === null) {
    ctx.addIssue({ code: 'custom', message: 'json должен сериализоваться в JSON' });
  } else if (size > INLINE_JSON_LIMIT_BYTES) {
    ctx.addIssue({
      code: 'custom',
      message: `json ${size} байт > ${INLINE_JSON_LIMIT_BYTES} — крупное передавайте в binary`,
      params: { code: EXECUTION_DATA_TOO_LARGE, sizeBytes: size },
    });
  }
});

export const PairedItemSchema = z.strictObject({
  /** Индекс item во входном батче. */
  item: z.int().nonnegative(),
  /** Номер входного порта (Merge: 0, 1…). */
  input: z.int().nonnegative().optional(),
});
export type PairedItem = z.infer<typeof PairedItemSchema>;

export const INodeExecutionDataSchema = z.strictObject({
  json: JsonObjectSchema,
  binary: z.record(BinaryPropertySchema, IBinaryFileRefSchema).optional(),
  pairedItem: PairedItemSchema.optional(),
  /** Обязателен внутри графа; при api/mcp заполняет сервер. */
  meta: ExecutionItemMetaSchema.optional(),
});
export type INodeExecutionData = z.infer<typeof INodeExecutionDataSchema>;

/** Выход узла: `[portIndex][item]`; для одного выхода — `[[...items]]`. */
export const NodeOutputSchema = z.array(z.array(INodeExecutionDataSchema));
export type NodeOutput = z.infer<typeof NodeOutputSchema>;

// ── Хелперы ─────────────────────────────────────────────────────────

/** Размер сериализованного значения в байтах UTF-8 или `null`, если оно не сериализуется. */
export function jsonByteSize(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? null : utf8ByteLength(serialized);
  } catch {
    return null;
  }
}

/** Путь из `file:///…` (декодированный) или `null`, если uri небезопасен. */
function artifactPath(uri: string): string | null {
  if (!uri.startsWith('file:///')) return null;
  let path: string;
  try {
    path = decodeURIComponent(uri.slice('file://'.length));
  } catch {
    return null;
  }
  if (path.includes('\0') || path.includes('\\')) return null;
  const segments = path.split('/').slice(1);
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return path;
}

/** `file://`-ссылка указывает строго внутрь каталога артефактов (`ELSYNC_ARTIFACTS_DIR`). */
export function isArtifactUriInside(uri: string, artifactsDir: string): boolean {
  const path = artifactPath(uri);
  const dir = artifactsDir.replace(/\/+$/, '');
  return path !== null && dir.startsWith('/') && path.startsWith(`${dir}/`);
}

/** JSON-объекты → items с `pairedItem` по индексу (выход узла 1:1 ко входу). */
export function packItems(jsons: readonly Record<string, unknown>[]): INodeExecutionData[] {
  return jsons.map((json, item) => ({ json, pairedItem: { item } }));
}

/** items → их `json` (для кода узла, которому бинарь не нужен). */
export function unpackItems(items: readonly INodeExecutionData[]): Record<string, unknown>[] {
  return items.map((i) => i.json);
}

/** Текст item для LLM/поиска: `json.text`, иначе `json.url`, иначе сериализованный `json`. */
export function itemText(item: INodeExecutionData): string {
  const { text, url } = item.json;
  if (typeof text === 'string') return text;
  if (typeof url === 'string') return url;
  return Object.keys(item.json).length === 0 ? '' : JSON.stringify(item.json);
}

// ── Адаптер V2 ↔ V3 (чтение снапшотов V2, spec §3.2) ───────────────

/** V2 `sourceType` ↔ V3 `triggerType` (единственное переименование: cron → schedule). */
const TRIGGER_FROM_SOURCE: Record<SourceType, ExecutionTriggerType> = {
  manual: 'manual',
  cron: 'schedule',
  calendar: 'calendar',
  file_watch: 'file_watch',
  drive_changes: 'drive_changes',
  event: 'event',
  messenger: 'messenger',
  device: 'device',
  api: 'api',
  mcp: 'mcp',
};
const SOURCE_FROM_TRIGGER: Record<ExecutionTriggerType, SourceType> = {
  manual: 'manual',
  schedule: 'cron',
  calendar: 'calendar',
  file_watch: 'file_watch',
  drive_changes: 'drive_changes',
  webhook: 'event',
  chat_command: 'messenger',
  messenger: 'messenger',
  device: 'device',
  api: 'api',
  mcp: 'mcp',
  event: 'event',
};

/** Ошибка преобразования ExecutionData (код — для `ElsyncError` на сервере). */
export class ExecutionDataError extends Error {
  constructor(
    readonly code: 'EXECUTION_DATA_INVALID',
    message: string,
  ) {
    super(message);
  }
}

function dataShape(data: unknown): LegacyDataShape {
  if (data === undefined) return 'none';
  if (typeof data === 'string') return 'string';
  if (Array.isArray(data)) return 'array';
  if (typeof data === 'object' && data !== null) return 'object';
  return 'scalar';
}

function toBinary(file: FileRef): IBinaryFileRef {
  return {
    uri: file.uri,
    mimeType: file.mime,
    fileName: file.name,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
    ...(file.remote && { remote: file.remote }),
  };
}

function toFileRef(ref: IBinaryFileRef): FileRef {
  return {
    uri: ref.uri,
    mime: ref.mimeType,
    name: ref.fileName,
    sizeBytes: ref.sizeBytes,
    sha256: ref.sha256,
    ...(ref.remote && { remote: ref.remote }),
  };
}

/** V2 `OriginContext` → V3 `ExecutionOriginContext` (переходный мост до V3-28). */
export function executionOriginFromLegacy(origin: OriginContext): ExecutionOriginContext {
  return {
    tenantId: origin.tenantId,
    namespace: origin.namespace,
    workflowRunId: origin.runId,
    triggerType: TRIGGER_FROM_SOURCE[origin.sourceType],
    triggeredAt: origin.triggeredAt,
    ...(origin.deviceId !== undefined && { deviceId: origin.deviceId }),
    ...(origin.accountId !== undefined && { accountId: origin.accountId }),
    ...(origin.userId !== undefined && { userId: origin.userId }),
  };
}

/**
 * V2 `PipelineDataPayload` → V3 item: `data: string` → `json.text`, объект → `json`,
 * массив → `json.items`, скаляр → `json.value`; `files[]` → `binary.file0..N`; `kind` → `meta.kind`.
 */
export function fromLegacyPayload(payload: PipelineDataPayload): INodeExecutionData {
  const shape = dataShape(payload.data);
  const json: Record<string, unknown> =
    shape === 'string'
      ? { text: payload.data }
      : shape === 'object'
        ? { ...(payload.data as Record<string, unknown>) }
        : shape === 'array'
          ? { items: payload.data }
          : shape === 'scalar'
            ? { value: payload.data }
            : {};
  const files = payload.files ?? [];
  const meta: ExecutionItemMeta = {
    itemId: payload.payloadId,
    itemKey: payload.itemKey,
    rootItemId: payload.lineage[0] ?? payload.payloadId,
    kind: payload.kind,
    origin: executionOriginFromLegacy(payload.origin),
    lineage: [...payload.lineage],
    producedBy: {
      nodeId: payload.producedBy.nodeId,
      nodeKey: payload.producedBy.elementKey,
      nodeVersion: payload.producedBy.elementVersion,
    },
    ...(Object.keys(payload.meta).length > 0 && { labels: { ...payload.meta } }),
    legacy: {
      dataShape: shape,
      sourceType: payload.origin.sourceType,
      createdAt: payload.createdAt,
    },
  };
  return {
    json,
    ...(payload.files !== undefined && {
      binary: Object.fromEntries(files.map((f, i) => [`file${i}`, toBinary(f)])),
    }),
    meta,
  };
}

function legacyData(json: Record<string, unknown>, shape: LegacyDataShape): unknown {
  switch (shape) {
    case 'none':
      return undefined;
    case 'string':
      return json['text'];
    case 'array':
      return json['items'];
    case 'scalar':
      return json['value'];
    case 'object':
      return { ...json };
  }
}

/** Форма `data` для item без `meta.legacy` (создан в V3): текст — строкой, пустой json — без data. */
function inferShape(item: INodeExecutionData): LegacyDataShape {
  const keys = Object.keys(item.json);
  if (keys.length === 0) return 'none';
  if (item.meta?.kind === 'text' && keys.length === 1 && typeof item.json['text'] === 'string') {
    return 'string';
  }
  return 'object';
}

/**
 * V3 item → V2 `PipelineDataPayload` (для старых потребителей до V3-13). Требует `meta` и
 * `meta.producedBy`; `createdAt` без `meta.legacy` — `now`.
 */
export function toLegacyPayload(
  item: INodeExecutionData,
  now: () => string = () => new Date().toISOString(),
): PipelineDataPayload {
  const { meta } = item;
  if (!meta?.producedBy) {
    throw new ExecutionDataError(
      'EXECUTION_DATA_INVALID',
      'toLegacyPayload: нужен meta.producedBy (item внутри графа)',
    );
  }
  const shape = meta.legacy?.dataShape ?? inferShape(item);
  const data = legacyData(item.json, shape);
  const files = item.binary === undefined ? undefined : Object.values(item.binary).map(toFileRef);
  const origin = meta.origin;
  return {
    payloadId: meta.itemId,
    origin: {
      tenantId: origin.tenantId,
      namespace: origin.namespace,
      runId: origin.workflowRunId,
      sourceType: meta.legacy?.sourceType ?? SOURCE_FROM_TRIGGER[origin.triggerType],
      triggeredAt: origin.triggeredAt,
      ...(origin.deviceId !== undefined && { deviceId: origin.deviceId }),
      ...(origin.accountId !== undefined && { accountId: origin.accountId }),
      ...(origin.userId !== undefined && { userId: origin.userId }),
    },
    kind: meta.kind ?? 'json',
    itemKey: meta.itemKey,
    ...(data !== undefined && { data }),
    ...(files !== undefined && { files }),
    meta: { ...(meta.labels ?? {}) },
    lineage: [...meta.lineage],
    producedBy: {
      nodeId: meta.producedBy.nodeId,
      elementKey: meta.producedBy.nodeKey,
      elementVersion: meta.producedBy.nodeVersion,
    },
    createdAt: meta.legacy?.createdAt ?? now(),
  };
}
