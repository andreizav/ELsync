import { z } from 'zod';
import { ElementKeySchema, IdSchema, IsoDateTimeSchema, SemverSchema } from './common.js';
import { OriginContextSchema } from './origin.js';

export const PayloadKindSchema = z.enum([
  'text',
  'file',
  'image',
  'audio',
  'video',
  'link',
  'json',
  'alert',
]);
export type PayloadKind = z.infer<typeof PayloadKindSchema>;

export const ContextModeSchema = z.enum(['result_only', 'full_history']);
export type ContextMode = z.infer<typeof ContextModeSchema>;

/** Предел лёгких данных в `data` (сериализованно, UTF-8). Больше — только файлом по ссылке `file://`. */
export const MAX_INLINE_DATA_BYTES = 256 * 1024;

/** Виды payload, у которых содержимое — всегда бинарь в `files`. */
export const FILE_PAYLOAD_KINDS = [
  'file',
  'image',
  'audio',
  'video',
] as const satisfies readonly PayloadKind[];

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/, 'SHA-256 в нижнем hex');

/**
 * Ссылка на артефакт в `ELSYNC_ARTIFACTS_DIR` (§3.1, инвариант 3).
 * @deprecated V2 — используйте `IBinaryFileRefSchema` (V3, снимается в V3-28).
 */
export const FileRefSchema = z.strictObject({
  /** `file:///var/elsync/artifacts/<runId>/<payloadId>/<name>` */
  uri: z
    .string()
    .startsWith('file:///', 'тяжёлые данные — только ссылкой file:// (абсолютный путь)'),
  mime: z.string().regex(/^[\w.+-]+\/[\w.+-]+$/, 'MIME вида type/subtype'),
  sizeBytes: z.int().nonnegative(),
  sha256: Sha256HexSchema,
  /** Имя файла без каталогов. */
  name: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^/\\\0]+$/, 'имя файла без разделителей пути'),
  /** Для облачных объектов. */
  remote: z
    .strictObject({
      provider: z.literal('gdrive'),
      fileId: z.string().min(1),
      parents: z.array(z.string().min(1)).optional(),
    })
    .optional(),
});
/** @deprecated V2 — используйте `IBinaryFileRef` (V3, снимается в V3-28). */
export type FileRef = z.infer<typeof FileRefSchema>;

export const LinkDataSchema = z.strictObject({
  url: z.url(),
  title: z.string().optional(),
});
export type LinkData = z.infer<typeof LinkDataSchema>;

export const PayloadMetaSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);
export type PayloadMeta = z.infer<typeof PayloadMetaSchema>;

export const ProducedBySchema = z.strictObject({
  /** `nodeKey` узла (≡ `GraphNode.id`). */
  nodeId: IdSchema,
  elementKey: ElementKeySchema,
  elementVersion: SemverSchema,
});

/**
 * Единый конверт между узлами (§3.1, инвариант 3).
 * @deprecated V2 — используйте `INodeExecutionDataSchema` (V3, снимается в V3-28).
 */
export const PipelineDataPayloadSchema = z
  .strictObject({
    /** uuid v7 */
    payloadId: IdSchema,
    origin: OriginContextSchema,
    kind: PayloadKindSchema,
    /** Dedup-ключ исходного item (§5.3). */
    itemKey: z.string().min(1),
    /** Лёгкие данные (≤ 256 КБ сериализованно): text → string, json → object, link → {url,title?}. */
    data: z.unknown().optional(),
    /** Тяжёлые артефакты. */
    files: z.array(FileRefSchema).optional(),
    /** Произвольные метки узлов. */
    meta: PayloadMetaSchema,
    /** payloadId предков в рамках runId (от источника к текущему). */
    lineage: z.array(IdSchema),
    producedBy: ProducedBySchema,
    createdAt: IsoDateTimeSchema,
  })
  .superRefine((payload, ctx) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    const { kind, data } = payload;
    const hasFiles = (payload.files?.length ?? 0) > 0;

    if (data !== undefined) {
      const inlineError = inlineDataError(data);
      if (inlineError) issue(inlineError, ['data']);
    }

    if ((FILE_PAYLOAD_KINDS as readonly PayloadKind[]).includes(kind)) {
      if (!hasFiles) issue(`payload вида ${kind} требует хотя бы один FileRef в files`, ['files']);
      return;
    }
    if (kind === 'alert') return;

    // text / json / link: данные либо в data, либо (если тяжёлые) файлом.
    if (data === undefined) {
      if (!hasFiles) issue(`payload вида ${kind} требует data или files`, ['data']);
      return;
    }
    if (kind === 'text' && typeof data !== 'string') {
      issue('для kind=text поле data — строка', ['data']);
    }
    if (kind === 'json' && (typeof data !== 'object' || data === null)) {
      issue('для kind=json поле data — объект или массив', ['data']);
    }
    if (kind === 'link' && !LinkDataSchema.safeParse(data).success) {
      issue('для kind=link поле data — { url, title? }', ['data']);
    }
  });
/** @deprecated V2 — используйте `INodeExecutionData` (V3, снимается в V3-28). */
export type PipelineDataPayload = z.infer<typeof PipelineDataPayloadSchema>;

export const NodeInputSchema = z.strictObject({
  current: PipelineDataPayloadSchema,
  /** Только при contextMode = 'full_history' (вся цепочка lineage текущего item). */
  history: z.array(PipelineDataPayloadSchema).optional(),
});
export type NodeInput = z.infer<typeof NodeInputSchema>;

/** Причина, по которой значение нельзя положить в `data`, либо `null`. */
function inlineDataError(data: unknown): string | null {
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return 'бинарные данные — только файлом по ссылке file://, не в data';
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(data);
  } catch {
    return 'data должно сериализоваться в JSON';
  }
  if (serialized === undefined) return 'data должно сериализоваться в JSON';
  if (utf8ByteLength(serialized) > MAX_INLINE_DATA_BYTES) {
    return `data больше ${MAX_INLINE_DATA_BYTES} байт — передайте файлом по ссылке file://`;
  }
  return null;
}

/** Длина строки в UTF-8 без TextEncoder/Buffer (пакет общий для Node и браузера). */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}
