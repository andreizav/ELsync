import { nodeKindFromElementKind } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineElement } from '../nodes/define-node.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { GraphValidatorService } from './graph-validator.service.js';

const SRC_ID = '01937a5e-0001-7000-8000-000000000001';
const MANIP_ID = '01937a5e-0002-7000-8000-000000000002';
const DST1_ID = '01937a5e-0003-7000-8000-000000000003';
const DST2_ID = '01937a5e-0004-7000-8000-000000000004';
const EDGE1 = '01937a5e-0010-7000-8000-000000000010';
const EDGE2 = '01937a5e-0011-7000-8000-000000000011';
const EDGE3 = '01937a5e-0012-7000-8000-000000000012';
const TRIG_ID = '01937a5e-0020-7000-8000-000000000020';

function makeValidator() {
  const srcEl = defineElement({
    key: 'test.source',
    version: '1.0.0',
    kind: 'SOURCE',
    name: { ru: 'S', en: 'S' },
    description: { ru: 'S', en: 'S' },
    inputKinds: [],
    outputKinds: ['image', 'text'],
    supportsWatch: true,
    config: z.strictObject({ path: z.string().min(1) }),
  });
  const noWatchSrc = defineElement({
    key: 'test.manual.source',
    version: '1.0.0',
    kind: 'SOURCE',
    name: { ru: 'SM', en: 'SM' },
    description: { ru: 'SM', en: 'SM' },
    inputKinds: [],
    outputKinds: ['text'],
    supportsWatch: false,
    config: z.strictObject({}),
  });
  const manipEl = defineElement({
    key: 'test.manip',
    version: '1.0.0',
    kind: 'MANIPULATOR',
    name: { ru: 'M', en: 'M' },
    description: { ru: 'M', en: 'M' },
    inputKinds: ['image', 'text'],
    outputKinds: ['image', 'json'],
    config: z.strictObject({ mode: z.enum(['a', 'b']).default('a') }),
  });
  const strictReceiver = defineElement({
    key: 'test.image.receiver',
    version: '1.0.0',
    kind: 'RECEIVER',
    name: { ru: 'RI', en: 'RI' },
    description: { ru: 'RI', en: 'RI' },
    inputKinds: ['image'],
    outputKinds: [],
    preserveIncomingKindDefault: true,
    config: z.strictObject({}),
  });
  /** V3-14-подобный сквозной узел с портами true/false (проверка портов и fan-in). */
  const ifEl = defineElement({
    key: 'flow.if.action',
    version: '1.0.0',
    kind: 'MANIPULATOR',
    name: { ru: 'If', en: 'If' },
    description: { ru: 'If', en: 'If' },
    inputKinds: ['image', 'text', 'json'],
    outputKinds: ['image', 'text', 'json'],
    config: z.strictObject({}),
  });
  const anyReceiver = defineElement({
    key: 'test.any.receiver',
    version: '1.0.0',
    kind: 'RECEIVER',
    name: { ru: 'RA', en: 'RA' },
    description: { ru: 'RA', en: 'RA' },
    inputKinds: ['image', 'json', 'text'],
    outputKinds: [],
    config: z.strictObject({}),
  });

  const defs = [srcEl, noWatchSrc, manipEl, strictReceiver, anyReceiver, ifEl];
  const row = (found: (typeof defs)[number], tenantId: string) => ({
    id: `def-${found.manifest.key}`,
    tenantId,
    key: found.manifest.key,
    version: found.manifest.version,
    kind: nodeKindFromElementKind(found.manifest.kind),
    origin: 'BUILTIN',
    status: 'PUBLISHED',
    name: found.manifest.name,
    description: found.manifest.description,
    configSchema: found.manifest.configSchema,
    inputKinds: found.manifest.inputKinds,
    outputKinds: found.manifest.outputKinds,
    requiredSecrets: [],
    implementationPath: found.implementationPath,
    gitBranch: null,
    gitCommit: null,
    inputSchema: null,
    outputSchema: null,
    exposeApi: found.manifest.kind === 'MANIPULATOR',
    exposeMcp: found.manifest.kind === 'MANIPULATOR',
    inputPorts: found.manifest.key === 'flow.if.action' ? [{ name: 'main' }] : null,
    outputPorts:
      found.manifest.key === 'flow.if.action' ? [{ name: 'true' }, { name: 'false' }] : null,
    createdAt: new Date(),
  });
  const fakePrisma = {
    nodeDefinition: {
      findMany: async ({ where }: { where: { tenantId: string } }) =>
        defs.map((d) => row(d, where.tenantId)),
    },
  } as unknown as PrismaService;

  const registry = new NodeRegistry(fakePrisma);
  for (const def of defs) registry.register(def);
  return new GraphValidatorService(fakePrisma, registry);
}

function node(id: string, elementKey: string, config: unknown = {}) {
  return {
    id,
    elementKey,
    elementVersion: '1.0.0',
    label: elementKey,
    config,
    contextMode: 'result_only' as const,
    status: 'DRAFT' as const,
    approved: false,
    position: { x: 0, y: 0 },
  };
}

function v2node(id: string, nodeType: string, config: unknown = {}) {
  return {
    id,
    nodeType,
    nodeVersion: '1.0.0',
    label: nodeType,
    config,
    contextMode: 'result_only' as const,
    status: 'DRAFT' as const,
    approved: false,
    position: { x: 0, y: 0 },
  };
}

async function expectErrorCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    expect.unreachable(`ожидалась ошибка ${code}`);
  } catch (err) {
    expect(err).toBeInstanceOf(ElsyncError);
    expect((err as ElsyncError).code).toBe(code);
  }
}

describe('GraphValidatorService', () => {
  const validator = makeValidator();

  it('принимает корректный DAG с fan-out и подставляет defaults в config', async () => {
    const res = await validator.validate('owner', {
      schemaVersion: 1,
      nodes: [
        node(SRC_ID, 'test.source', { path: '/tmp/in' }),
        node(MANIP_ID, 'test.manip', {}),
        node(DST1_ID, 'test.any.receiver', {}),
        node(DST2_ID, 'test.any.receiver', {}),
      ],
      edges: [
        { id: EDGE1, from: SRC_ID, to: MANIP_ID },
        { id: EDGE2, from: MANIP_ID, to: DST1_ID },
        { id: EDGE3, from: MANIP_ID, to: DST2_ID },
      ],
      triggers: [
        { id: TRIG_ID, type: 'FILE_WATCH', enabled: true, sourceNodeId: SRC_ID, config: {} },
      ],
    });
    expect(res.topologicalOrder).toEqual([SRC_ID, MANIP_ID, DST1_ID, DST2_ID]);
    expect(res.nodesByKey.get(MANIP_ID)?.config).toEqual({ mode: 'a' });
  });

  it('отклоняет цикл между узлами (GRAPH_CYCLE_DETECTED)', async () => {
    await expectErrorCode(
      validator.validate('owner', {
        schemaVersion: 1,
        nodes: [
          node(SRC_ID, 'test.source', { path: '/tmp' }),
          node(MANIP_ID, 'test.manip', {}),
          node(DST1_ID, 'test.manip', {}),
        ],
        edges: [
          { id: EDGE1, from: SRC_ID, to: MANIP_ID },
          { id: EDGE2, from: MANIP_ID, to: DST1_ID },
          { id: EDGE3, from: DST1_ID, to: MANIP_ID },
        ],
        triggers: [],
      }),
      'GRAPH_CYCLE_DETECTED',
    );
  });

  it('V3-13: fan-in (inDegree > 1) разрешён; граф v1 мигрирует в v2 с портами main', async () => {
    const res = await validator.validate('owner', {
      schemaVersion: 1,
      nodes: [
        node(SRC_ID, 'test.source', { path: '/a' }),
        node(MANIP_ID, 'test.source', { path: '/b' }),
        node(DST1_ID, 'test.any.receiver', {}),
      ],
      edges: [
        { id: EDGE1, from: SRC_ID, to: DST1_ID },
        { id: EDGE2, from: MANIP_ID, to: DST1_ID },
      ],
      triggers: [],
    });
    expect(res.graph.schemaVersion).toBe(2);
    expect(res.graph.edges.map((e) => [e.fromPort, e.toPort])).toEqual([
      ['main', 'main'],
      ['main', 'main'],
    ]);
    expect(res.graph.nodes[0]?.nodeType).toBe('test.trigger');
    expect(res.nodesByKey.get(SRC_ID)?.definitionKey).toBe('test.source');
    expect(res.topologicalOrder.at(-1)).toBe(DST1_ID);
  });

  it('V3-13: граф v2 — порты проверяются по каталогу (GRAPH_PORT_INVALID), true/false у If', async () => {
    const v2 = (fromPort: string) => ({
      schemaVersion: 2,
      nodes: [
        v2node(SRC_ID, 'test.trigger', { path: '/a' }),
        v2node(MANIP_ID, 'flow.if.action', {}),
        v2node(DST1_ID, 'test.any.destination', {}),
        v2node(DST2_ID, 'test.any.destination', {}),
      ],
      edges: [
        { id: EDGE1, from: SRC_ID, to: MANIP_ID },
        { id: EDGE2, from: MANIP_ID, fromPort, to: DST1_ID },
        { id: EDGE3, from: MANIP_ID, fromPort: 'false', to: DST2_ID },
      ],
    });
    const ok = await validator.validate('owner', v2('true'));
    expect(ok.nodesByKey.get(MANIP_ID)?.ports).toEqual({
      inputs: ['main'],
      outputs: ['true', 'false'],
    });
    await expectErrorCode(validator.validate('owner', v2('main')), 'GRAPH_PORT_INVALID');
  });

  it('отклоняет несовместимость видов с preserveIncomingKind=true (GRAPH_KIND_MISMATCH)', async () => {
    await expectErrorCode(
      validator.validate('owner', {
        schemaVersion: 1,
        nodes: [
          node(SRC_ID, 'test.source', { path: '/a' }),
          node(DST1_ID, 'test.image.receiver', {}),
        ],
        edges: [{ id: EDGE1, from: SRC_ID, to: DST1_ID }],
        triggers: [],
      }),
      'GRAPH_KIND_MISMATCH',
    );
  });

  it('проверяет config узла (GRAPH_NODE_CONFIG_INVALID) и supportsWatch триггера (GRAPH_TRIGGER_INVALID)', async () => {
    await expectErrorCode(
      validator.validate('owner', {
        schemaVersion: 1,
        nodes: [node(SRC_ID, 'test.source', {})],
        edges: [],
        triggers: [],
      }),
      'GRAPH_NODE_CONFIG_INVALID',
    );

    await expectErrorCode(
      validator.validate('owner', {
        schemaVersion: 1,
        nodes: [node(SRC_ID, 'test.manual.source', {})],
        edges: [],
        triggers: [
          { id: TRIG_ID, type: 'FILE_WATCH', enabled: true, sourceNodeId: SRC_ID, config: {} },
        ],
      }),
      'GRAPH_TRIGGER_INVALID',
    );

    // V3-05: не больше одного триггера на узел-источник (уникальность trigger_states.node_key).
    await expectErrorCode(
      validator.validate('owner', {
        schemaVersion: 1,
        nodes: [node(SRC_ID, 'test.source', { path: '/tmp' })],
        edges: [],
        triggers: [
          { id: TRIG_ID, type: 'MANUAL', enabled: true, sourceNodeId: SRC_ID, config: {} },
          {
            id: '01937a5e-0021-7000-8000-000000000021',
            type: 'FILE_WATCH',
            enabled: true,
            sourceNodeId: SRC_ID,
            config: {},
          },
        ],
      }),
      'GRAPH_TRIGGER_INVALID',
    );
  });

  it('в режиме draft разрешает пустую конфигурацию и несвязанный узел, сохраняя проверку циклов и совместимости', async () => {
    const res = await validator.validate(
      'owner',
      {
        schemaVersion: 1,
        nodes: [node(SRC_ID, 'test.source', {}), node(MANIP_ID, 'test.manip', {})],
        edges: [],
        triggers: [],
      },
      { mode: 'draft' },
    );
    expect(res.topologicalOrder).toEqual([SRC_ID, MANIP_ID]);

    await expectErrorCode(
      validator.validate(
        'owner',
        {
          schemaVersion: 1,
          nodes: [node(SRC_ID, 'test.source', {}), node(DST1_ID, 'test.image.receiver', {})],
          edges: [{ id: EDGE1, from: SRC_ID, to: DST1_ID }],
          triggers: [],
        },
        { mode: 'draft' },
      ),
      'GRAPH_KIND_MISMATCH',
    );
  });
});
