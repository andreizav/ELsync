import { z } from 'zod';
import {
  INodeExecutionDataSchema,
  fromLegacyPayload,
  jsonByteSize,
  type INodeExecutionData,
} from './execution-data.js';
import { MAIN_PORT } from './node.js';
import { PipelineDataPayloadSchema } from './payload.js';

/**
 * Хранимый снапшот входа/выхода шага V3 (`execution_snapshots.payload`, V3-13, spec §4.2 п. 5):
 * батчи `INodeExecutionData[]` по портам (вход — по `toPort`, выход — по `fromPort`).
 * Строки V2 (`PipelineDataPayload`) читаются через `fromLegacyPayload` как `{ main: [item] }`.
 */
export const EXECUTION_SNAPSHOT_FORMAT = 'elsync.items/v3';

const SnapshotPortSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_]+$/);

export const StoredExecutionSnapshotSchema = z.strictObject({
  format: z.literal(EXECUTION_SNAPSHOT_FORMAT),
  ports: z.record(SnapshotPortSchema, z.array(INodeExecutionDataSchema)),
});
export type StoredExecutionSnapshot = z.infer<typeof StoredExecutionSnapshotSchema>;

export type SnapshotPorts = Record<string, INodeExecutionData[]>;

/** Батчи по портам → хранимый снапшот (пустые порты не пишутся). */
export function packSnapshot(ports: Readonly<SnapshotPorts>): StoredExecutionSnapshot {
  const nonEmpty = Object.entries(ports).filter(([, items]) => items.length > 0);
  return StoredExecutionSnapshotSchema.parse({
    format: EXECUTION_SNAPSHOT_FORMAT,
    ports: Object.fromEntries(nonEmpty),
  });
}

export interface UnpackedSnapshot {
  ports: SnapshotPorts;
  /** Строка V2 (`PipelineDataPayload`), прочитанная через `fromLegacyPayload`. */
  legacy: boolean;
}

/**
 * Снапшот из БД → батчи по портам. V3 — как есть; V2 — один item на порту `main`.
 * Неизвестная форма — `null` (вызывающий решает: ошибка API или пропуск).
 */
export function unpackSnapshot(payload: unknown): UnpackedSnapshot | null {
  const v3 = StoredExecutionSnapshotSchema.safeParse(payload);
  if (v3.success) return { ports: v3.data.ports, legacy: false };
  const v2 = PipelineDataPayloadSchema.safeParse(payload);
  if (v2.success) return { ports: { [MAIN_PORT]: [fromLegacyPayload(v2.data)] }, legacy: true };
  return null;
}

/** Все items снапшота подряд в порядке портов (`main` первым). */
export function snapshotItems(ports: Readonly<SnapshotPorts>): INodeExecutionData[] {
  const names = Object.keys(ports).sort((a, b) =>
    a === MAIN_PORT ? -1 : b === MAIN_PORT ? 1 : a.localeCompare(b),
  );
  return names.flatMap((name) => ports[name] ?? []);
}

/** Число items по портам (для журнала шагов и бейджей веток). */
export function snapshotPortCounts(ports: Readonly<SnapshotPorts>): Record<string, number> {
  return Object.fromEntries(Object.entries(ports).map(([name, items]) => [name, items.length]));
}

/** Предел `json` одного item в ответе API (spec §10.1: ≤ 16 КБ, иначе `truncated`). */
export const SNAPSHOT_ITEM_JSON_PREVIEW_BYTES = 16 * 1024;

/**
 * Item для ответа API: `json` больше предела заменяется превью `{ _truncated, _preview }`
 * (`binary`, `pairedItem`, `meta` сохраняются). Возвращает item и флаг обрезки.
 */
export function previewSnapshotItem(
  item: INodeExecutionData,
  maxBytes = SNAPSHOT_ITEM_JSON_PREVIEW_BYTES,
): { item: INodeExecutionData; truncated: boolean } {
  const size = jsonByteSize(item.json) ?? 0;
  if (size <= maxBytes) return { item, truncated: false };
  const serialized = JSON.stringify(item.json);
  const preview = serialized.slice(0, Math.max(0, Math.floor(maxBytes / 4)));
  return {
    item: { ...item, json: { _truncated: true, _bytes: size, _preview: preview } },
    truncated: true,
  };
}
