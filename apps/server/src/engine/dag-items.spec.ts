import type { INodeExecutionData, PipelineDataPayload, SnapshotPorts } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import {
  DELIVERED_PORT,
  collectNodeInput,
  countPortItems,
  deliveredReceipts,
  indexItems,
  isBranchInactive,
  legacyOutputItem,
  lineageHistory,
  nodeOutputToPorts,
  orderedInput,
} from './dag-items.js';
import { checkMoveReceipts } from './move-to-cloud.js';

const RUN = '018f0000-0000-7000-8000-0000000000aa';
const T = '018f0000-0000-7000-8000-0000000000c1';
const ROOT = '018f0000-0000-7000-8000-000000000001';
const A = '018f0000-0000-7000-8000-000000000002';

function item(
  itemId: string,
  lineage: string[],
  json: Record<string, unknown> = {},
): INodeExecutionData {
  return {
    json,
    meta: {
      itemId,
      itemKey: 'k',
      rootItemId: lineage[0] ?? itemId,
      kind: 'json',
      origin: {
        tenantId: 'owner',
        namespace: 'default',
        workflowRunId: RUN,
        triggerType: 'manual',
        triggeredAt: '2026-12-03T00:00:00.000Z',
      },
      lineage,
      producedBy: { nodeId: T, nodeKey: 'test.trigger', nodeVersion: '1.0.0' },
    },
  };
}

describe('dag-items (V3-13)', () => {
  it('collectNodeInput: fan-in по toPort, порядок рёбер; неактивный порт If — пусто', () => {
    const outputs = new Map<string, SnapshotPorts>([
      ['if', { true: [item(A, [ROOT])] }],
      ['t', { main: [item(ROOT, [])] }],
    ]);
    const edges = [
      { from: 't', fromPort: 'main', to: 'm', toPort: '0' },
      { from: 'if', fromPort: 'true', to: 'm', toPort: '1' },
      { from: 'if', fromPort: 'false', to: 'd', toPort: 'main' },
    ];
    const m = collectNodeInput('m', edges, outputs);
    expect(Object.keys(m)).toEqual(['0', '1']);
    expect(countPortItems(m)).toBe(2);
    expect(orderedInput(m, ['0', '1']).map((b) => b.length)).toEqual([1, 1]);
    expect(countPortItems(collectNodeInput('d', edges, outputs))).toBe(0);
  });

  it('nodeOutputToPorts: meta от pairedItem, lineage дописывается, сквозной item не меняется', () => {
    const root = item(ROOT, []);
    const ports = nodeOutputToPorts(
      [[{ json: { x: 1 }, pairedItem: { item: 0 } }], [root]],
      ['true', 'false'],
      [[root]],
      { nodeKey: 'n1', definitionKey: 'flow.if.action', definitionVersion: '1.0.0' },
    );
    const produced = ports['true']?.[0];
    expect(produced?.meta?.lineage).toEqual([ROOT]);
    expect(produced?.meta?.rootItemId).toBe(ROOT);
    expect(produced?.meta?.producedBy?.nodeId).toBe('n1');
    expect(produced?.meta?.itemId).not.toBe(ROOT);
    expect(ports['false']?.[0]).toEqual(root);
    expect(() =>
      nodeOutputToPorts([[], [], []], ['main'], [[root]], {
        nodeKey: 'n1',
        definitionKey: 'x.action',
        definitionVersion: '1.0.0',
      }),
    ).toThrow(/3 выходов/);
  });

  it('legacyOutputItem: lineage включает вход, rootItemId — от входа, pairedItem', () => {
    const input = item(A, [ROOT]);
    const payload: PipelineDataPayload = {
      payloadId: '018f0000-0000-7000-8000-000000000003',
      origin: {
        tenantId: 'owner',
        namespace: 'default',
        runId: RUN,
        sourceType: 'manual',
        triggeredAt: '2026-12-03T00:00:00.000Z',
      },
      kind: 'text',
      itemKey: 'k',
      data: 'out',
      meta: {},
      lineage: [],
      producedBy: { nodeId: T, elementKey: 'x.y', elementVersion: '1.0.0' },
      createdAt: '2026-12-03T00:00:00.000Z',
    };
    const out = legacyOutputItem(payload, input, { item: 0, input: 1 });
    expect(out.meta?.lineage).toEqual([ROOT, A]);
    expect(out.meta?.rootItemId).toBe(ROOT);
    expect(out.pairedItem).toEqual({ item: 0, input: 1 });
    expect(legacyOutputItem(payload, input, { item: 2, input: 0 }).pairedItem).toEqual({ item: 2 });
  });

  it('full_history: предки по lineage из выходов прохода', () => {
    const outputs = new Map<string, SnapshotPorts>([
      ['t', { main: [item(ROOT, [])] }],
      ['a', { main: [item(A, [ROOT])] }],
    ]);
    const hist = lineageHistory(
      item('018f0000-0000-7000-8000-000000000009', [ROOT, A]),
      indexItems(outputs),
    );
    expect(hist.map((h) => h.meta?.itemId)).toEqual([ROOT, A]);
  });

  it('квитанции Destination и BRANCH_INACTIVE', () => {
    const ports = {
      [DELIVERED_PORT]: [
        { json: { receipt: { ref: 'gdrive:1', sha256: 'aa', verified: true } } },
        { json: { deliveredRef: '/x' } },
      ],
    };
    expect(deliveredReceipts(ports)).toEqual([
      { ref: 'gdrive:1', sha256: 'aa', verified: true },
      null,
    ]);
    expect(isBranchInactive({ code: 'BRANCH_INACTIVE' })).toBe(true);
    expect(isBranchInactive(null)).toBe(false);
  });
});

describe('checkMoveReceipts (V3-13, Verify-Before-Delete по всем активным веткам)', () => {
  const ok = { ref: 'gdrive:1', sha256: 'aa', verified: true };
  it('все активные ветки сверены с SHA оригинала → удалять', () => {
    expect(
      checkMoveReceipts(
        [
          { nodeKey: 'd1', receipts: [ok] },
          { nodeKey: 'd2', receipts: [{ ...ok, ref: '/local' }] },
        ],
        'aa',
      ),
    ).toEqual({ ok: true, receipts: [ok, { ...ok, ref: '/local' }] });
  });
  it('нет ни одной доставки или квитанции → TRANSFER_RECEIPT_MISSING', () => {
    expect(checkMoveReceipts([], 'aa')).toMatchObject({
      ok: false,
      error: { code: 'TRANSFER_RECEIPT_MISSING' },
    });
    expect(checkMoveReceipts([{ nodeKey: 'd1', receipts: [null] }], 'aa')).toMatchObject({
      ok: false,
      error: { code: 'TRANSFER_RECEIPT_MISSING' },
    });
  });
  it('SHA не совпал или не verified → TRANSFER_VERIFY_FAILED', () => {
    expect(checkMoveReceipts([{ nodeKey: 'd1', receipts: [ok] }], 'bb')).toMatchObject({
      ok: false,
      error: { code: 'TRANSFER_VERIFY_FAILED' },
    });
    expect(
      checkMoveReceipts([{ nodeKey: 'd1', receipts: [{ ...ok, verified: false }] }], 'aa'),
    ).toMatchObject({ ok: false, error: { code: 'TRANSFER_VERIFY_FAILED' } });
  });
});
