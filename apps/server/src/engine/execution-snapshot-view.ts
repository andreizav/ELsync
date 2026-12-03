import {
  ExecutionSnapshotViewSchema,
  previewSnapshotItem,
  snapshotItems,
  snapshotPortCounts,
  unpackSnapshot,
  type ExecutionSnapshotView,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';

export interface ExecutionSnapshotRow {
  id: string;
  workflowRunId: string;
  payload: unknown;
  createdAt: Date;
}

/**
 * Снапшот шага → представление V3 для журнала (V3-13): батч `items` (порты подряд, `main`
 * первым), `json` item ≤ 16 КБ (иначе превью и `truncated`), число items по портам.
 * Строки V2 (`PipelineDataPayload`) читаются через `fromLegacyPayload` (`legacy: true`).
 */
export function toExecutionSnapshotView(
  row: ExecutionSnapshotRow,
  nodeId: string,
): ExecutionSnapshotView {
  const unpacked = unpackSnapshot(row.payload);
  if (!unpacked) {
    throw new ElsyncError(
      'RUN_SNAPSHOT_INVALID',
      'Снапшот шага не соответствует ни INodeExecutionData[], ни PipelineDataPayload',
      { snapshotId: row.id },
      { status: 500 },
    );
  }
  const all = snapshotItems(unpacked.ports);
  const previews = all.map((item) => previewSnapshotItem(item));
  return ExecutionSnapshotViewSchema.parse({
    id: row.id,
    workflowRunId: row.workflowRunId,
    nodeId,
    items: previews.map((p) => p.item),
    truncated: previews.some((p) => p.truncated),
    itemsBytes: Buffer.byteLength(JSON.stringify(all), 'utf8'),
    ports: snapshotPortCounts(unpacked.ports),
    legacy: unpacked.legacy,
    createdAt: row.createdAt.toISOString(),
  });
}
