import { z } from 'zod';
import type { INodeExecutionData } from './execution-data.js';
import { MAIN_PORT_DEF, type NodePort } from './ports.js';

/**
 * Узлы управления потоком (V3-14, spec §4.2): `flow.if.action` (ветвление по портам `true/false`)
 * и `flow.merge.action` (слияние входов `0/1`). Конфиги, порты и чистая логика — здесь, чтобы
 * сервер (обработчики) и web (инспектор/lab) опирались на один контракт.
 */

export const FLOW_IF_KEY = 'flow.if.action';
export const FLOW_MERGE_KEY = 'flow.merge.action';

export const FLOW_IF_INPUT_PORTS: readonly NodePort[] = [MAIN_PORT_DEF];
export const FLOW_IF_OUTPUT_PORTS: readonly NodePort[] = [
  { name: 'true', label: { ru: 'Да', en: 'True' } },
  { name: 'false', label: { ru: 'Нет', en: 'False' } },
];
export const FLOW_MERGE_INPUT_PORTS: readonly NodePort[] = [
  { name: '0', label: { ru: 'Вход 1', en: 'Input 1' } },
  { name: '1', label: { ru: 'Вход 2', en: 'Input 2' } },
];
export const FLOW_MERGE_OUTPUT_PORTS: readonly NodePort[] = [MAIN_PORT_DEF];

export const FLOW_IF_OPERATORS = [
  'equals',
  'not_equals',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'exists',
  'is_empty',
  'regex',
] as const;
export const FlowIfOperatorSchema = z.enum(FLOW_IF_OPERATORS);
export type FlowIfOperator = z.infer<typeof FlowIfOperatorSchema>;

/** Операторы без правого операнда. */
const UNARY_OPERATORS: ReadonlySet<FlowIfOperator> = new Set(['exists', 'is_empty']);

/** Предел длины шаблона `regex` (защита от тяжёлых выражений в конфиге). */
export const FLOW_IF_REGEX_MAX_LENGTH = 256;
/** Строка длиннее не проверяется `regex` целиком — только её начало. */
export const FLOW_IF_REGEX_SUBJECT_MAX_LENGTH = 10_000;

export const FlowIfConditionSchema = z
  .strictObject({
    /** Путь в `item.json` через точку: `invoice.total`, `lines.0.sku`. */
    field: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[^.\s]+(\.[^.\s]+)*$/, 'путь через точку без пробелов'),
    operator: FlowIfOperatorSchema,
    value: z.union([z.string().max(1024), z.number(), z.boolean(), z.null()]).optional(),
  })
  .superRefine((c, ctx) => {
    if (!UNARY_OPERATORS.has(c.operator) && c.value === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `оператору ${c.operator} нужен value`,
        path: ['value'],
      });
    }
    if (c.operator === 'regex') {
      const pattern = typeof c.value === 'string' ? c.value : '';
      if (pattern.length === 0 || pattern.length > FLOW_IF_REGEX_MAX_LENGTH) {
        ctx.addIssue({
          code: 'custom',
          message: `regex: 1…${FLOW_IF_REGEX_MAX_LENGTH} символов`,
          path: ['value'],
        });
        return;
      }
      try {
        new RegExp(pattern);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'regex не компилируется', path: ['value'] });
      }
    }
  });
export type FlowIfCondition = z.infer<typeof FlowIfConditionSchema>;

export const FlowIfConfigSchema = z.strictObject({
  combinator: z.enum(['and', 'or']).default('and'),
  conditions: z.array(FlowIfConditionSchema).min(1).max(20),
});
export type FlowIfConfig = z.infer<typeof FlowIfConfigSchema>;

/**
 * Режимы Merge: `append` — входы подряд (одна неактивная ветка допустима), `wait_all` — то же,
 * но без items хотя бы на одном входе выход пуст, `merge_by_root` — пары items с одинаковым
 * `meta.rootItemId` сливаются в один (`json`/`binary` второго входа поверх первого).
 */
export const FLOW_MERGE_MODES = ['append', 'wait_all', 'merge_by_root'] as const;
export const FlowMergeConfigSchema = z.strictObject({
  mode: z.enum(FLOW_MERGE_MODES).default('append'),
});
export type FlowMergeConfig = z.infer<typeof FlowMergeConfigSchema>;

/** Значение по пути `a.b.0.c` в json item (`undefined`, если пути нет). */
export function readJsonPath(json: Record<string, unknown>, path: string): unknown {
  let current: unknown = json;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function looselyEquals(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (actual === undefined || actual === null || typeof actual === 'object') return false;
  if (expected === undefined || expected === null) return false;
  return String(actual) === String(expected);
}

export function evaluateFlowCondition(
  json: Record<string, unknown>,
  condition: FlowIfCondition,
): boolean {
  const actual = readJsonPath(json, condition.field);
  const expected = condition.value;
  switch (condition.operator) {
    case 'equals':
      return looselyEquals(actual, expected);
    case 'not_equals':
      return !looselyEquals(actual, expected);
    case 'contains':
      if (typeof actual === 'string') return actual.includes(String(expected));
      if (Array.isArray(actual)) return actual.some((v) => looselyEquals(v, expected));
      return false;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const a = asNumber(actual);
      const b = asNumber(expected);
      if (a === null || b === null) return false;
      if (condition.operator === 'gt') return a > b;
      if (condition.operator === 'gte') return a >= b;
      if (condition.operator === 'lt') return a < b;
      return a <= b;
    }
    case 'exists':
      return actual !== undefined && actual !== null;
    case 'is_empty':
      return isEmptyValue(actual);
    case 'regex':
      return (
        typeof actual === 'string' &&
        new RegExp(String(expected)).test(actual.slice(0, FLOW_IF_REGEX_SUBJECT_MAX_LENGTH))
      );
  }
}

/** Итог If для item: `and` — все условия, `or` — хотя бы одно. */
export function evaluateFlowIf(json: Record<string, unknown>, config: FlowIfConfig): boolean {
  return config.combinator === 'and'
    ? config.conditions.every((c) => evaluateFlowCondition(json, c))
    : config.conditions.some((c) => evaluateFlowCondition(json, c));
}

/**
 * If: каждый item входа уходит на `true` или `false` без изменений (тот же `meta.itemId`),
 * `pairedItem` — индекс во входе. Возвращает выход `[true[], false[]]`.
 */
export function splitFlowIf(
  items: readonly INodeExecutionData[],
  config: FlowIfConfig,
): [INodeExecutionData[], INodeExecutionData[]] {
  const onTrue: INodeExecutionData[] = [];
  const onFalse: INodeExecutionData[] = [];
  items.forEach((item, index) => {
    const routed = { ...item, pairedItem: { item: index } };
    (evaluateFlowIf(item.json, config) ? onTrue : onFalse).push(routed);
  });
  return [onTrue, onFalse];
}

/**
 * Merge: входы `[port][item]` → один выход `main`. `append`/`wait_all` пропускают items без
 * изменений; `merge_by_root` создаёт новый item на пару (meta допишет раннер по `pairedItem`).
 */
export function mergeFlowInputs(
  inputs: readonly (readonly INodeExecutionData[])[],
  config: FlowMergeConfig,
): INodeExecutionData[] {
  if (config.mode === 'wait_all' && inputs.some((batch) => batch.length === 0)) return [];
  if (config.mode !== 'merge_by_root') {
    return inputs.flatMap((batch, input) =>
      batch.map((item, index) => ({
        ...item,
        pairedItem: input === 0 ? { item: index } : { item: index, input },
      })),
    );
  }
  const [first = [], ...rest] = inputs;
  const merged: INodeExecutionData[] = [];
  first.forEach((left, index) => {
    const root = left.meta?.rootItemId;
    if (root === undefined) return;
    const partners = rest
      .map((batch) => batch.find((it) => it.meta?.rootItemId === root))
      .filter((it): it is INodeExecutionData => it !== undefined);
    if (partners.length !== rest.length) return;
    let json: Record<string, unknown> = { ...left.json };
    let binary = left.binary ? { ...left.binary } : undefined;
    for (const partner of partners) {
      json = { ...json, ...partner.json };
      if (partner.binary) binary = { ...(binary ?? {}), ...partner.binary };
    }
    merged.push({
      json,
      ...(binary !== undefined && { binary }),
      pairedItem: { item: index },
    });
  });
  return merged;
}
