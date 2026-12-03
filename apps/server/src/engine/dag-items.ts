import { randomUUID } from 'node:crypto';
import {
  INodeExecutionDataSchema,
  MAIN_PORT,
  fromLegacyPayload,
  snapshotItems,
  type INodeExecutionData,
  type NodeOutput,
  type PipelineDataPayload,
  type SnapshotPorts,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';

/**
 * Чистые функции DAG-раннера V3-13 (spec §4.2): сбор входа узла по портам, нормализация
 * выхода в батчи `INodeExecutionData[]`, история `full_history` по `meta.lineage`.
 */

export interface DagEdge {
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
}

/** Код пропуска шага неактивной ветки (If/пустой выход) — не ошибка и не PARTIAL. */
export const BRANCH_INACTIVE = 'BRANCH_INACTIVE';

/**
 * Вход узла: items всех входящих рёбер, сгруппированные по `toPort` (порядок рёбер сохраняется).
 * Порты, которых нет в манифесте узла, — ошибка конфигурации (валидатор их не пропускает).
 */
export function collectNodeInput(
  nodeKey: string,
  edges: readonly DagEdge[],
  outputs: ReadonlyMap<string, SnapshotPorts>,
): SnapshotPorts {
  const ports: SnapshotPorts = {};
  for (const edge of edges) {
    if (edge.to !== nodeKey) continue;
    const items = outputs.get(edge.from)?.[edge.fromPort] ?? [];
    (ports[edge.toPort] ??= []).push(...items);
  }
  return ports;
}

export function countPortItems(ports: Readonly<SnapshotPorts>): number {
  return Object.values(ports).reduce((sum, items) => sum + items.length, 0);
}

/** Батчи в порядке входных портов манифеста (`input[portIndex][item]`) для V3-обработчика. */
export function orderedInput(
  ports: Readonly<SnapshotPorts>,
  inputPortNames: readonly string[],
): INodeExecutionData[][] {
  return inputPortNames.map((name) => ports[name] ?? []);
}

export interface ProducingNode {
  nodeKey: string;
  definitionKey: string;
  definitionVersion: string;
}

/**
 * Выход V3-обработчика `[portIndex][item]` → батчи по именам выходных портов. Items без `meta`
 * (или чужие) получают meta от своего `pairedItem` входа: новый `itemId`, lineage предка + он сам,
 * тот же `rootItemId`/`origin`, `producedBy` — этот узел.
 */
export function nodeOutputToPorts(
  output: NodeOutput,
  outputPortNames: readonly string[],
  input: readonly INodeExecutionData[][],
  node: ProducingNode,
): SnapshotPorts {
  if (output.length > outputPortNames.length) {
    throw new ElsyncError(
      'ELEMENT_OUTPUT_INVALID',
      `Узел ${node.definitionKey} вернул ${output.length} выходов, в манифесте ${outputPortNames.length}`,
      { outputs: output.length, ports: outputPortNames.length },
    );
  }
  const firstInput = input.flat()[0];
  const ports: SnapshotPorts = {};
  output.forEach((batch, portIndex) => {
    const name = outputPortNames[portIndex];
    if (name === undefined) return;
    ports[name] = batch.map((raw) => {
      const item = INodeExecutionDataSchema.parse(raw);
      const paired = item.pairedItem
        ? input[item.pairedItem.input ?? 0]?.[item.pairedItem.item]
        : (input[0]?.[0] ?? firstInput);
      return withProducedMeta(item, paired, node);
    });
  });
  return ports;
}

function withProducedMeta(
  item: INodeExecutionData,
  parent: INodeExecutionData | undefined,
  node: ProducingNode,
): INodeExecutionData {
  const parentMeta = parent?.meta;
  if (!parentMeta) {
    if (item.meta) return item;
    throw new ElsyncError(
      'ELEMENT_OUTPUT_INVALID',
      `Узел ${node.definitionKey} вернул item без meta и без pairedItem`,
    );
  }
  // Сквозной item (If/Merge) — тот же itemId: meta входа сохраняется как есть.
  if (item.meta && item.meta.itemId === parentMeta.itemId) return item;
  const { legacy: _legacy, ...baseMeta } = parentMeta;
  const lineage = parentMeta.lineage.includes(parentMeta.itemId)
    ? [...parentMeta.lineage]
    : [...parentMeta.lineage, parentMeta.itemId];
  return {
    ...item,
    meta: {
      ...baseMeta,
      ...(item.meta?.kind !== undefined && { kind: item.meta.kind }),
      ...(item.meta?.labels !== undefined && { labels: item.meta.labels }),
      itemId:
        item.meta?.itemId && item.meta.itemId !== parentMeta.itemId
          ? item.meta.itemId
          : randomUUID(),
      lineage,
      producedBy: {
        nodeId: node.nodeKey,
        nodeKey: node.definitionKey,
        nodeVersion: node.definitionVersion,
      },
    },
  };
}

/**
 * Выход V2-манипулятора (`PipelineDataPayload`) для одного входного item → item V3: lineage
 * обязан включать вход (дописываем, если манипулятор забыл), `pairedItem` — индекс во входе.
 */
export function legacyOutputItem(
  payload: PipelineDataPayload,
  input: INodeExecutionData,
  pairedItem: { item: number; input: number },
): INodeExecutionData {
  const inputId = input.meta?.itemId;
  const lineage =
    inputId === undefined || payload.lineage.includes(inputId)
      ? payload.lineage
      : [...(input.meta?.lineage ?? []), inputId];
  const item = fromLegacyPayload({ ...payload, lineage });
  return {
    ...item,
    pairedItem: pairedItem.input === 0 ? { item: pairedItem.item } : pairedItem,
    ...(item.meta && {
      meta: { ...item.meta, rootItemId: input.meta?.rootItemId ?? item.meta.rootItemId },
    }),
  };
}

/** Индекс всех items прохода по `itemId` — для `full_history` без чтения БД. */
export function indexItems(
  outputs: ReadonlyMap<string, SnapshotPorts>,
): Map<string, INodeExecutionData> {
  const byId = new Map<string, INodeExecutionData>();
  for (const ports of outputs.values()) {
    for (const item of snapshotItems(ports)) {
      if (item.meta) byId.set(item.meta.itemId, item);
    }
  }
  return byId;
}

/** Предки item по `meta.lineage` (от триггера к родителю), найденные в проходе. */
export function lineageHistory(
  item: INodeExecutionData,
  byId: ReadonlyMap<string, INodeExecutionData>,
): INodeExecutionData[] {
  return (item.meta?.lineage ?? [])
    .map((id) => byId.get(id))
    .filter((it): it is INodeExecutionData => it !== undefined);
}

/** Метки item триггера (V2 `meta`): `dedupKey`, `sourcePath`, `contentSha256`… */
export function itemLabel(item: INodeExecutionData | undefined, key: string): unknown {
  return item?.meta?.labels?.[key];
}

export function mainPorts(items: INodeExecutionData[]): SnapshotPorts {
  return { [MAIN_PORT]: items };
}

/** Порт снапшота выхода Destination: по item на доставку (`deliveredRef`, `receipt`). */
export const DELIVERED_PORT = 'delivered';

export function isBranchInactive(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === BRANCH_INACTIVE
  );
}

export interface DeliveredReceipt {
  ref: string;
  sha256: string;
  verified: boolean;
}

/** Квитанции из выхода Destination (`null` — доставка без квитанции). */
export function deliveredReceipts(
  ports: SnapshotPorts | undefined,
): Array<DeliveredReceipt | null> {
  return (ports?.[DELIVERED_PORT] ?? []).map((it) => {
    const r = it.json['receipt'];
    if (typeof r !== 'object' || r === null) return null;
    const { ref, sha256, verified } = r as Record<string, unknown>;
    return typeof ref === 'string' && typeof sha256 === 'string' && typeof verified === 'boolean'
      ? { ref, sha256, verified }
      : null;
  });
}
