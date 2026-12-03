import { describe, expect, it } from 'vitest';
import type { PipelineDataPayload } from './payload.js';
import { nodePortNames } from './node.js';
import { migrateGraphV2toV1, type WorkflowGraph } from './workflow.js';
import {
  EXECUTION_SNAPSHOT_FORMAT,
  packSnapshot,
  previewSnapshotItem,
  snapshotItems,
  snapshotPortCounts,
  unpackSnapshot,
} from './execution-snapshot.js';

const legacy: PipelineDataPayload = {
  payloadId: '018f0000-0000-7000-8000-000000000001',
  origin: {
    tenantId: 'owner',
    namespace: 'default',
    runId: '018f0000-0000-7000-8000-0000000000aa',
    sourceType: 'manual',
    triggeredAt: '2026-12-03T00:00:00.000Z',
  },
  kind: 'text',
  itemKey: 'a.txt',
  data: 'hello',
  meta: {},
  lineage: [],
  producedBy: {
    nodeId: '018f0000-0000-7000-8000-0000000000c1',
    elementKey: 'local.folder.source',
    elementVersion: '1.0.0',
  },
  createdAt: '2026-12-03T00:00:00.000Z',
};

describe('ExecutionSnapshot V3 (V3-13)', () => {
  it('pack/unpack: батчи по портам, пустые порты не пишутся', () => {
    const stored = packSnapshot({
      true: [{ json: { n: 1 }, pairedItem: { item: 0 } }],
      false: [],
    });
    expect(stored.format).toBe(EXECUTION_SNAPSHOT_FORMAT);
    expect(Object.keys(stored.ports)).toEqual(['true']);
    const back = unpackSnapshot(JSON.parse(JSON.stringify(stored)));
    expect(back).toEqual({
      ports: { true: [{ json: { n: 1 }, pairedItem: { item: 0 } }] },
      legacy: false,
    });
  });

  it('legacy V2-снапшот читается через fromLegacyPayload как { main: [item] }', () => {
    const back = unpackSnapshot(legacy);
    expect(back?.legacy).toBe(true);
    const [item] = back?.ports['main'] ?? [];
    expect(item?.json).toEqual({ text: 'hello' });
    expect(item?.meta?.itemId).toBe(legacy.payloadId);
    expect(item?.meta?.rootItemId).toBe(legacy.payloadId);
  });

  it('неизвестная форма → null', () => {
    expect(unpackSnapshot({ foo: 1 })).toBeNull();
    expect(unpackSnapshot(null)).toBeNull();
  });

  it('snapshotItems: main первым; счётчики по портам', () => {
    const ports = {
      '1': [{ json: { b: 1 } }],
      main: [{ json: { a: 1 } }],
      '0': [{ json: { c: 1 } }],
    };
    expect(snapshotItems(ports).map((i) => i.json)).toEqual([{ a: 1 }, { c: 1 }, { b: 1 }]);
    expect(snapshotPortCounts(ports)).toEqual({ '1': 1, main: 1, '0': 1 });
  });

  it('превью: json больше предела заменяется усечённым', () => {
    const big = { json: { text: 'x'.repeat(40_000) }, pairedItem: { item: 0 } };
    const { item, truncated } = previewSnapshotItem(big, 1024);
    expect(truncated).toBe(true);
    expect(item.json['_truncated']).toBe(true);
    expect(item.pairedItem).toEqual({ item: 0 });
    expect(previewSnapshotItem({ json: { a: 1 } }).truncated).toBe(false);
  });

  it('nodePortNames: манифест или порты по виду узла', () => {
    expect(nodePortNames('TRIGGER')).toEqual({ inputs: [], outputs: ['main'] });
    expect(nodePortNames('DESTINATION', null, null)).toEqual({ inputs: ['main'], outputs: [] });
    expect(
      nodePortNames('ACTION', [{ name: 'main' }], [{ name: 'true' }, { name: 'false' }]),
    ).toEqual({ inputs: ['main'], outputs: ['true', 'false'] });
  });

  it('migrateGraphV2toV1(skip): вебхук без аналога в V2 опускается, а не бросает', () => {
    const graph: WorkflowGraph = {
      schemaVersion: 2,
      nodes: [
        {
          id: '018f0000-0000-7000-8000-0000000000b1',
          nodeType: 'webhook.http.trigger',
          nodeVersion: '1.0.0',
          label: 'Hook',
          config: {},
          activation: { mode: 'webhook', method: 'POST', path: 'in' },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
    };
    expect(() => migrateGraphV2toV1(graph)).toThrow();
    expect(migrateGraphV2toV1(graph, null, (k) => k, 'skip').triggers).toEqual([]);
  });
});
