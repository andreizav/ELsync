import { describe, expect, it } from 'vitest';
import type { INodeExecutionData } from './execution-data.js';
import {
  FLOW_IF_OPERATORS,
  FlowIfConfigSchema,
  FlowMergeConfigSchema,
  evaluateFlowCondition,
  evaluateFlowIf,
  mergeFlowInputs,
  readJsonPath,
  splitFlowIf,
  type FlowIfOperator,
} from './flow.js';
import { ElementManifestSchema } from './element.js';
import { nodeManifestFromElement } from './v3-views.js';

const R1 = '018f0000-0000-7000-8000-000000000001';
const R2 = '018f0000-0000-7000-8000-000000000002';

function item(
  json: Record<string, unknown>,
  rootItemId?: string,
  itemId = rootItemId,
): INodeExecutionData {
  return {
    json,
    ...(rootItemId !== undefined &&
      itemId !== undefined && {
        meta: {
          itemId,
          itemKey: 'k',
          rootItemId,
          origin: {
            tenantId: 'owner',
            namespace: 'default',
            workflowRunId: R1,
            triggerType: 'manual',
            triggeredAt: '2026-12-03T00:00:00.000Z',
          },
          lineage: [],
        },
      }),
  };
}

describe('flow.if.action — операторы (V3-14)', () => {
  const json = {
    total: 12400,
    totalStr: '12400',
    name: 'Счёт №482',
    tags: ['bill', 'urgent'],
    empty: '',
    nested: { list: [{ sku: 'A-1' }] },
    nothing: null,
  };
  const cases: Array<[FlowIfOperator, string, unknown, boolean]> = [
    ['equals', 'total', 12400, true],
    ['equals', 'totalStr', 12400, true],
    ['equals', 'nested.list.0.sku', 'A-1', true],
    ['not_equals', 'name', 'x', true],
    ['contains', 'name', '482', true],
    ['contains', 'tags', 'urgent', true],
    ['contains', 'total', '12', false],
    ['gt', 'total', 1000, true],
    ['gte', 'totalStr', 12400, true],
    ['lt', 'total', 100, false],
    ['lte', 'name', 5, false],
    ['exists', 'nested.list', undefined, true],
    ['exists', 'nothing', undefined, false],
    ['is_empty', 'empty', undefined, true],
    ['is_empty', 'missing.path', undefined, true],
    ['is_empty', 'tags', undefined, false],
    ['regex', 'name', '^Счёт №\\d+$', true],
    ['regex', 'total', '\\d+', false],
  ];
  it.each(cases)('%s(%s, %j) → %s', (operator, field, value, expected) => {
    const condition = FlowIfConfigSchema.parse({
      conditions: [{ field, operator, ...(value !== undefined && { value }) }],
    }).conditions[0];
    if (!condition) throw new Error('нет условия');
    expect(evaluateFlowCondition(json, condition)).toBe(expected);
  });

  it('все 10 операторов покрыты', () => {
    expect(new Set(cases.map((c) => c[0]))).toEqual(new Set(FLOW_IF_OPERATORS));
  });

  it('AND/OR', () => {
    const conditions = [
      { field: 'total', operator: 'gt', value: 100 },
      { field: 'name', operator: 'contains', value: 'нет' },
    ];
    expect(evaluateFlowIf(json, FlowIfConfigSchema.parse({ conditions }))).toBe(false);
    expect(evaluateFlowIf(json, FlowIfConfigSchema.parse({ combinator: 'or', conditions }))).toBe(
      true,
    );
  });

  it('конфиг: value обязателен у бинарных операторов, regex компилируется и ограничен', () => {
    expect(
      FlowIfConfigSchema.safeParse({ conditions: [{ field: 'a', operator: 'gt' }] }).success,
    ).toBe(false);
    expect(
      FlowIfConfigSchema.safeParse({ conditions: [{ field: 'a', operator: 'regex', value: '(' }] })
        .success,
    ).toBe(false);
    expect(
      FlowIfConfigSchema.safeParse({
        conditions: [{ field: 'a', operator: 'regex', value: 'x'.repeat(300) }],
      }).success,
    ).toBe(false);
    expect(FlowIfConfigSchema.safeParse({ conditions: [] }).success).toBe(false);
    expect(readJsonPath({ a: { b: [1, 2] } }, 'a.b.1')).toBe(2);
  });

  it('splitFlowIf: items без изменений на true/false, pairedItem — индекс во входе', () => {
    const [t, f] = splitFlowIf(
      [item({ n: 5 }, R1), item({ n: 1 }, R2)],
      FlowIfConfigSchema.parse({ conditions: [{ field: 'n', operator: 'gt', value: 3 }] }),
    );
    expect(t.map((i) => [i.json, i.pairedItem, i.meta?.itemId])).toEqual([
      [{ n: 5 }, { item: 0 }, R1],
    ]);
    expect(f.map((i) => i.pairedItem)).toEqual([{ item: 1 }]);
  });
});

describe('flow.merge.action — режимы (V3-14)', () => {
  const a = [item({ a: 1, shared: 'A' }, R1), item({ a: 2 }, R2)];
  const b = [item({ b: 1, shared: 'B' }, R1, '018f0000-0000-7000-8000-0000000000b1')];

  it('append: входы подряд, одна неактивная ветка допустима', () => {
    const out = mergeFlowInputs([a, []], FlowMergeConfigSchema.parse({}));
    expect(out.map((i) => i.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
    expect(mergeFlowInputs([a, b], { mode: 'append' }).at(-1)?.pairedItem).toEqual({
      item: 0,
      input: 1,
    });
  });

  it('wait_all: без items на любом входе — пустой выход', () => {
    expect(mergeFlowInputs([a, []], { mode: 'wait_all' })).toEqual([]);
    expect(mergeFlowInputs([a, b], { mode: 'wait_all' })).toHaveLength(3);
  });

  it('merge_by_root: пары по meta.rootItemId, json второго входа поверх первого', () => {
    const out = mergeFlowInputs([a, b], { mode: 'merge_by_root' });
    expect(out).toEqual([{ json: { a: 1, b: 1, shared: 'B' }, pairedItem: { item: 0 } }]);
  });
});

describe('манифест с портами (V3-14)', () => {
  const base = {
    key: 'flow.if.action',
    version: '1.0.0',
    kind: 'MANIPULATOR',
    name: { ru: 'If', en: 'If' },
    description: { ru: 'If', en: 'If' },
    inputKinds: ['json'],
    outputKinds: ['json'],
    configSchema: {},
  };
  it('порты MANIPULATOR попадают в NodeManifest V3', () => {
    const manifest = ElementManifestSchema.parse({
      ...base,
      outputPorts: [
        { name: 'true', label: { ru: 'Да', en: 'True' } },
        { name: 'false', label: { ru: 'Нет', en: 'False' } },
      ],
    });
    expect(nodeManifestFromElement(manifest).outputPorts.map((p) => p.name)).toEqual([
      'true',
      'false',
    ]);
    expect(nodeManifestFromElement(manifest).inputPorts.map((p) => p.name)).toEqual(['main']);
  });
  it('порты у SOURCE и повторы имён запрещены', () => {
    expect(
      ElementManifestSchema.safeParse({
        ...base,
        key: 'x.source',
        kind: 'SOURCE',
        inputKinds: [],
        outputPorts: [{ name: 'main', label: { ru: 'a', en: 'a' } }],
      }).success,
    ).toBe(false);
    expect(
      ElementManifestSchema.safeParse({
        ...base,
        inputPorts: [
          { name: '0', label: { ru: 'a', en: 'a' } },
          { name: '0', label: { ru: 'b', en: 'b' } },
        ],
      }).success,
    ).toBe(false);
  });
});
