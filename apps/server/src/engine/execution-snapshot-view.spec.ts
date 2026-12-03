import {
  ExecutionSnapshotViewSchema,
  SNAPSHOT_ITEM_JSON_PREVIEW_BYTES,
  packSnapshot,
  type PipelineDataPayload,
} from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { ElsyncError } from '../common/elsync-error.js';
import { toExecutionSnapshotView } from './execution-snapshot-view.js';

const SNAPSHOT_ID = '0193a5b0-0000-7000-8000-000000000001';
const RUN_ID = '0193a5b0-0000-7000-8000-000000000002';
const NODE_ID = '0193a5b0-0000-7000-8000-000000000003';
const CREATED = new Date('2026-12-03T10:00:00.000Z');

const legacy: PipelineDataPayload = {
  payloadId: SNAPSHOT_ID,
  origin: {
    tenantId: 'owner',
    namespace: 'default',
    runId: RUN_ID,
    sourceType: 'manual',
    triggeredAt: '2026-12-03T00:00:00.000Z',
  },
  kind: 'text',
  itemKey: 'a.txt',
  data: 'привет',
  meta: { name: 'a.txt' },
  lineage: [],
  producedBy: { nodeId: NODE_ID, elementKey: 'test.items.source', elementVersion: '1.0.0' },
  createdAt: '2026-12-03T00:00:00.000Z',
};

const row = (payload: unknown) => ({
  id: SNAPSHOT_ID,
  workflowRunId: RUN_ID,
  payload,
  createdAt: CREATED,
});

describe('toExecutionSnapshotView (V3-13)', () => {
  it('батч V3: items по портам подряд (main первым), счётчики портов', () => {
    const view = toExecutionSnapshotView(
      row(
        packSnapshot({
          false: [{ json: { n: 2 } }],
          main: [{ json: { n: 1 } }],
        }),
      ),
      NODE_ID,
    );
    expect(ExecutionSnapshotViewSchema.parse(view)).toEqual(view);
    expect(view.items.map((i) => i.json)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(view.ports).toEqual({ false: 1, main: 1 });
    expect(view).toMatchObject({ nodeId: NODE_ID, truncated: false, legacy: false });
    expect(view.createdAt).toBe(CREATED.toISOString());
  });

  it('legacy V2-снапшот читается через fromLegacyPayload', () => {
    const view = toExecutionSnapshotView(row(legacy), NODE_ID);
    expect(view.legacy).toBe(true);
    expect(view.items).toHaveLength(1);
    expect(view.items[0]?.json).toEqual({ text: 'привет' });
    expect(view.items[0]?.meta?.itemKey).toBe('a.txt');
    expect(view.items[0]?.meta?.labels).toEqual({ name: 'a.txt' });
  });

  it('json больше 16 КБ → превью и truncated, itemsBytes — полный размер', () => {
    const big = 'x'.repeat(SNAPSHOT_ITEM_JSON_PREVIEW_BYTES + 100);
    const view = toExecutionSnapshotView(row(packSnapshot({ main: [{ json: { big } }] })), NODE_ID);
    expect(view.truncated).toBe(true);
    expect(view.items[0]?.json['_truncated']).toBe(true);
    expect(view.itemsBytes).toBeGreaterThan(SNAPSHOT_ITEM_JSON_PREVIEW_BYTES);
  });

  it('неизвестная форма → RUN_SNAPSHOT_INVALID (500)', () => {
    expect(() => toExecutionSnapshotView(row({ foo: 1 }), NODE_ID)).toThrow(ElsyncError);
    try {
      toExecutionSnapshotView(row({ foo: 1 }), NODE_ID);
    } catch (error) {
      expect((error as ElsyncError).code).toBe('RUN_SNAPSHOT_INVALID');
    }
  });
});
