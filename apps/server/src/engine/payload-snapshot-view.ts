import {
  FileRefSchema,
  IdSchema,
  IsoDateTimeSchema,
  PayloadKindSchema,
  PayloadMetaSchema,
  ProducedBySchema,
  SNAPSHOT_DATA_PREVIEW_BYTES,
  type PayloadSnapshotView,
} from '@elsync/shared';
import { z } from 'zod';
import { ElsyncError } from '../common/elsync-error.js';

/** Поля сохранённого `PipelineDataPayload`, нужные журналу (origin и прочее не отдаём). */
const StoredSnapshotPayloadSchema = z.object({
  kind: PayloadKindSchema,
  itemKey: z.string().min(1),
  producedBy: ProducedBySchema,
  lineage: z.array(IdSchema),
  meta: PayloadMetaSchema,
  files: z.array(FileRefSchema).optional(),
  data: z.unknown().optional(),
  createdAt: IsoDateTimeSchema,
});

export interface PayloadSnapshotRow {
  id: string;
  workflowRunId: string;
  payload: unknown;
}

/** Обрезает строку по границе UTF-8 не длиннее `maxBytes` байт. */
function truncateUtf8(text: string, maxBytes: number): string {
  const sliced = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
  // Разрезанный многобайтовый символ декодируется как U+FFFD — отбрасываем его.
  return sliced.endsWith('�') ? sliced.slice(0, -1) : sliced;
}

/** Снапшот шага → представление для журнала: превью `data` ≤ `SNAPSHOT_DATA_PREVIEW_BYTES`. */
export function toPayloadSnapshotView(row: PayloadSnapshotRow): PayloadSnapshotView {
  const parsed = StoredSnapshotPayloadSchema.safeParse(row.payload);
  if (!parsed.success) {
    throw new ElsyncError(
      'RUN_SNAPSHOT_INVALID',
      'Снапшот шага не соответствует PipelineDataPayload',
      { snapshotId: row.id, issues: parsed.error.issues.slice(0, 5) },
      { status: 500 },
    );
  }
  const { data, files, ...rest } = parsed.data;

  const base = { id: row.id, runId: row.workflowRunId, ...rest, files: files ?? [] };
  if (data === undefined) {
    return { ...base, dataBytes: 0, dataTruncated: false };
  }

  const serialized = JSON.stringify(data) ?? '';
  const dataBytes = Buffer.byteLength(serialized, 'utf8');
  if (dataBytes <= SNAPSHOT_DATA_PREVIEW_BYTES) {
    return { ...base, data, dataBytes, dataTruncated: false };
  }
  const preview = typeof data === 'string' ? data : serialized;
  return {
    ...base,
    data: truncateUtf8(preview, SNAPSHOT_DATA_PREVIEW_BYTES),
    dataBytes,
    dataTruncated: true,
  };
}
