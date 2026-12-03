import { PayloadSnapshotViewSchema, SNAPSHOT_DATA_PREVIEW_BYTES } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { ElsyncError } from '../common/elsync-error.js';
import { toPayloadSnapshotView } from './payload-snapshot-view.js';

const SNAPSHOT_ID = '0193a5b0-0000-7000-8000-000000000001';
const RUN_ID = '0193a5b0-0000-7000-8000-000000000002';

function storedPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    payloadId: SNAPSHOT_ID,
    origin: { tenantId: 'owner', namespace: 'routine:x', runId: RUN_ID, sourceType: 'routine' },
    kind: 'text',
    itemKey: 'item-1',
    meta: { name: 'a.txt' },
    lineage: [],
    producedBy: {
      nodeId: '0193a5b0-0000-7000-8000-000000000003',
      elementKey: 'test.items.source',
      elementVersion: '1.0.0',
    },
    createdAt: '2026-11-29T10:00:00.000Z',
    ...overrides,
  };
}

describe('toPayloadSnapshotView', () => {
  it('отдаёт поля конверта без origin, маленький data — как есть', () => {
    const view = toPayloadSnapshotView({
      id: SNAPSHOT_ID,
      workflowRunId: RUN_ID,
      payload: storedPayload({ data: { text: 'привет' } }),
    });
    expect(PayloadSnapshotViewSchema.parse(view)).toEqual(view);
    expect(view).not.toHaveProperty('origin');
    expect(view.data).toEqual({ text: 'привет' });
    expect(view.dataTruncated).toBe(false);
    expect(view.dataBytes).toBe(Buffer.byteLength(JSON.stringify({ text: 'привет' })));
    expect(view.files).toEqual([]);
  });

  it('без data: dataBytes = 0, файлы — только ссылками', () => {
    const file = {
      uri: 'file:///var/elsync/artifacts/r/p/a.jpg',
      mime: 'image/jpeg',
      sizeBytes: 10,
      sha256: 'a'.repeat(64),
      name: 'a.jpg',
    };
    const view = toPayloadSnapshotView({
      id: SNAPSHOT_ID,
      workflowRunId: RUN_ID,
      payload: storedPayload({ kind: 'image', files: [file] }),
    });
    expect(view.data).toBeUndefined();
    expect(view.dataBytes).toBe(0);
    expect(view.files).toEqual([file]);
  });

  it('большой текст усекается по границе UTF-8 до предела превью', () => {
    const big = 'ж'.repeat(SNAPSHOT_DATA_PREVIEW_BYTES); // 2 байта на символ
    const view = toPayloadSnapshotView({
      id: SNAPSHOT_ID,
      workflowRunId: RUN_ID,
      payload: storedPayload({ data: big }),
    });
    expect(view.dataTruncated).toBe(true);
    expect(view.dataBytes).toBe(Buffer.byteLength(JSON.stringify(big)));
    expect(typeof view.data).toBe('string');
    const preview = view.data as string;
    expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(SNAPSHOT_DATA_PREVIEW_BYTES);
    expect(preview).not.toContain('�');
    expect(big.startsWith(preview)).toBe(true);
  });

  it('большой JSON отдаётся строкой с началом сериализации', () => {
    const data = { rows: Array.from({ length: 2000 }, (_, i) => ({ i, v: 'x'.repeat(10) })) };
    const view = toPayloadSnapshotView({
      id: SNAPSHOT_ID,
      workflowRunId: RUN_ID,
      payload: storedPayload({ data }),
    });
    expect(view.dataTruncated).toBe(true);
    expect(JSON.stringify(data).startsWith(view.data as string)).toBe(true);
  });

  it('битый снапшот → RUN_SNAPSHOT_INVALID, а не пустой ответ', () => {
    expect(() =>
      toPayloadSnapshotView({ id: SNAPSHOT_ID, workflowRunId: RUN_ID, payload: { kind: 'nope' } }),
    ).toThrow(ElsyncError);
    let caught: unknown = null;
    try {
      toPayloadSnapshotView({ id: SNAPSHOT_ID, workflowRunId: RUN_ID, payload: null });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ElsyncError);
    expect((caught as ElsyncError).code).toBe('RUN_SNAPSHOT_INVALID');
  });
});
