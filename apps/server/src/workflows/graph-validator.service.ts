import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  RoutineGraphSchema,
  canonicalNodeKey,
  elementKindFromNodeKind,
  findWorkflowGraphIssues,
  migrateGraphV1toV2,
  nodeManifestFromElement,
  nodePortNames,
  resolveNodeKey,
  type ElementKind,
  type ElementManifest,
  type GraphNodeV3,
  type NodeKind,
  type NodePortNames,
  type PayloadKind,
  type TriggerActivation,
  type TriggerSpec,
  type WorkflowGraph,
  type WorkflowGraphIssue,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';
import type { NodeDefinition as NodeDefinitionRow } from '../generated/prisma/client.js';
import { toWorkflowGraphV2, type CatalogKeyMap } from './stored-graph.js';

export interface ValidatedGraphNodeMeta {
  elementDefinitionId: string;
  /** Ключ строки каталога (реестр обработчиков). */
  definitionKey: string;
  manifest: ElementManifest;
  kind: NodeKind;
  ports: NodePortNames;
  config: unknown;
}

export interface ValidatedWorkflowGraph {
  graph: WorkflowGraph;
  topologicalOrder: string[];
  nodesByKey: Map<string, ValidatedGraphNodeMeta>;
}

/**
 * Узлы, пропускающие данные без смены вида (V3-14: If/Merge): их выходные виды = виды входов,
 * поэтому совместимость `inputKinds`/`preserveIncomingKind` проверяется сквозь них.
 */
export const PASSTHROUGH_NODE_KEYS: ReadonlySet<string> = new Set([
  'flow.if.action',
  'flow.merge.action',
]);

const ISSUE_CODES: Record<WorkflowGraphIssue['code'], string> = {
  GRAPH_CYCLE: 'GRAPH_CYCLE_DETECTED',
  TRIGGER_HAS_INPUT: 'GRAPH_TOPOLOGY_INVALID',
  DESTINATION_HAS_OUTPUT: 'GRAPH_TOPOLOGY_INVALID',
  ACTIVATION_NOT_TRIGGER: 'GRAPH_TRIGGER_INVALID',
  UNKNOWN_PORT: 'GRAPH_PORT_INVALID',
  NO_TRIGGER: 'GRAPH_TOPOLOGY_INVALID',
};

function badGraph(code: string, message: string, details?: unknown): ElsyncError {
  return new ElsyncError(code, message, details, { status: 400 });
}

/**
 * Валидатор графа сценария V3 (§4.2, V3-13) поверх `findWorkflowGraphIssues` из `@elsync/shared`:
 * - принимает граф v2, а v1 (`/routines/*`, старые фикстуры) мигрирует на лету;
 * - узлы есть в каталоге, `config` — по `configSchema` (в DRAFT неполный допустим);
 * - DAG без циклов, порты `fromPort → toPort` существуют, fan-in (`inDegree > 1`) разрешён;
 * - TRIGGER без входов, DESTINATION без выходов, в strict — каждый не-TRIGGER связан;
 * - совместимость видов на рёбрах и `preserveIncomingKind` (сквозь If/Merge);
 * - `activation: watch|poll` — только у источника с `supportsWatch`.
 */
@Injectable()
export class GraphValidatorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: NodeRegistry,
  ) {}

  /** Каталог tenant в обе стороны (V2-ключ строки ↔ V3 `nodeType`). */
  async catalogKeys(tenantId: string): Promise<CatalogKeyMap> {
    const rows = await this.prisma.nodeDefinition.findMany({
      where: { tenantId },
      select: { key: true, kind: true },
    });
    return catalogKeyMapOf(rows);
  }

  async validate(
    tenantId: string,
    rawGraph: unknown,
    options: { mode?: 'draft' | 'strict' } = {},
  ): Promise<ValidatedWorkflowGraph> {
    const mode = options.mode ?? 'strict';
    const rows = await this.prisma.nodeDefinition.findMany({ where: { tenantId } });
    const keys = catalogKeyMapOf(rows);
    this.checkV1Triggers(rawGraph);
    const graph = toWorkflowGraphV2(rawGraph, keys);

    const nodesByKey = new Map<string, ValidatedGraphNodeMeta>();
    for (const node of graph.nodes) {
      const def = findDefinition(rows, node.nodeType, node.nodeVersion);
      if (!def) {
        throw badGraph(
          'GRAPH_ELEMENT_NOT_FOUND',
          `Узел ${node.nodeType}@${node.nodeVersion} не найден в каталоге`,
          {
            nodeId: node.id,
            elementKey: node.nodeType,
            elementVersion: node.nodeVersion,
          },
        );
      }
      const manifest = this.registry.toCatalogItem(def).manifest;
      nodesByKey.set(node.id, {
        elementDefinitionId: def.id,
        definitionKey: def.key,
        manifest,
        kind: def.kind,
        ports: nodePortNames(def.kind, portList(def.inputPorts), portList(def.outputPorts)),
        config: this.validateNodeConfig(manifest, node, mode),
      });
    }

    // Инварианты DAG и порты — общей проверкой из @elsync/shared (порты — по узлу каталога).
    const portsByType = new Map<string, NodePortNames>();
    for (const node of graph.nodes) {
      const meta = nodesByKey.get(node.id);
      if (meta) portsByType.set(node.nodeType, meta.ports);
    }
    const [issue] = findWorkflowGraphIssues(graph, { ports: (type) => portsByType.get(type) });
    if (issue) {
      throw badGraph(ISSUE_CODES[issue.code], issue.message, {
        issue: issue.code,
        ...(issue.nodeId && { nodeId: issue.nodeId }),
        ...(issue.edgeId && { edgeId: issue.edgeId }),
      });
    }

    const topologicalOrder = topologicalOrderOf(graph);
    const inDegree = new Map(graph.nodes.map((n) => [n.id, 0]));
    for (const e of graph.edges) inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    if (mode === 'strict') {
      for (const node of graph.nodes) {
        const meta = nodesByKey.get(node.id);
        if (meta && meta.kind !== 'TRIGGER' && (inDegree.get(node.id) ?? 0) === 0) {
          throw badGraph(
            'GRAPH_TOPOLOGY_INVALID',
            `Узел ${node.label} (${meta.kind}) должен быть связан с триггером`,
            { nodeId: node.id },
          );
        }
      }
    }

    this.checkKinds(graph, topologicalOrder, nodesByKey);
    this.checkActivations(graph, nodesByKey);
    return { graph, topologicalOrder, nodesByKey };
  }

  private validateNodeConfig(
    manifest: ElementManifest,
    node: GraphNodeV3,
    mode: 'draft' | 'strict',
  ): unknown {
    if (mode === 'strict') {
      return this.registry.validateConfig(manifest, node.config, 'GRAPH_NODE_CONFIG_INVALID');
    }
    try {
      return this.registry.validateConfig(manifest, node.config, 'GRAPH_NODE_CONFIG_INVALID');
    } catch {
      // В черновике (DRAFT) узел можно положить на холст с пустой или неполной конфигурацией.
      return typeof node.config === 'object' && node.config !== null && !Array.isArray(node.config)
        ? node.config
        : {};
    }
  }

  /**
   * Виды данных на рёбрах: выход предка ∩ вход потомка ≠ ∅; DESTINATION с
   * `preserveIncomingKind` принимает все виды выхода предка. If/Merge — сквозные.
   */
  private checkKinds(
    graph: WorkflowGraph,
    order: readonly string[],
    nodesByKey: ReadonlyMap<string, ValidatedGraphNodeMeta>,
  ): void {
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const incoming = new Map<string, string[]>();
    for (const e of graph.edges) incoming.set(e.to, [...(incoming.get(e.to) ?? []), e.from]);
    const effectiveOut = new Map<string, PayloadKind[]>();
    for (const id of order) {
      const meta = nodesByKey.get(id);
      if (!meta) continue;
      if (PASSTHROUGH_NODE_KEYS.has(canonicalNodeKey(meta.definitionKey))) {
        const union = new Set<PayloadKind>();
        for (const from of incoming.get(id) ?? []) {
          for (const k of effectiveOut.get(from) ?? []) union.add(k);
        }
        effectiveOut.set(id, [...union]);
      } else {
        effectiveOut.set(id, meta.manifest.outputKinds);
      }
    }

    for (const edge of graph.edges) {
      const fromMeta = nodesByKey.get(edge.from);
      const toMeta = nodesByKey.get(edge.to);
      const toNode = nodeById.get(edge.to);
      if (!fromMeta || !toMeta || !toNode) continue;
      const fromKinds = effectiveOut.get(edge.from) ?? [];
      // Сквозной узел без связанного входа (черновик) — видов ещё нет, проверять нечего.
      if (
        fromKinds.length === 0 ||
        PASSTHROUGH_NODE_KEYS.has(canonicalNodeKey(toMeta.definitionKey))
      ) {
        continue;
      }
      const common = fromKinds.filter((k) => toMeta.manifest.inputKinds.includes(k));
      if (common.length === 0) {
        throw badGraph(
          'GRAPH_KIND_MISMATCH',
          `Несовместимые типы данных на ребре ${fromMeta.manifest.key} → ${toMeta.manifest.key}`,
          { edgeId: edge.id, fromKinds, toKinds: toMeta.manifest.inputKinds },
        );
      }
      const preserve =
        toMeta.kind === 'DESTINATION' &&
        (toNode.preserveIncomingKind ?? toMeta.manifest.preserveIncomingKindDefault ?? true);
      if (preserve) {
        const unsupported = fromKinds.filter((k) => !toMeta.manifest.inputKinds.includes(k));
        if (unsupported.length > 0) {
          throw badGraph(
            'GRAPH_KIND_MISMATCH',
            `Доставка ${toMeta.manifest.key} с preserveIncomingKind=true не поддерживает виды: ${unsupported.join(', ')}`,
            { edgeId: edge.id, unsupported },
          );
        }
      }
    }
  }

  private checkActivations(
    graph: WorkflowGraph,
    nodesByKey: ReadonlyMap<string, ValidatedGraphNodeMeta>,
  ): void {
    for (const node of graph.nodes) {
      const mode = node.activation?.mode;
      if (mode === undefined || mode === 'manual') continue;
      const meta = nodesByKey.get(node.id);
      // Режим активации должен быть среди `activationModes` триггера (каталог V3)
      const allowed =
        meta?.kind === 'TRIGGER'
          ? (nodeManifestFromElement(meta.manifest).activationModes ?? [])
          : [];
      if (!allowed.includes(mode)) {
        throw badGraph(
          'GRAPH_TRIGGER_INVALID',
          `Триггер ${meta?.definitionKey ?? node.nodeType} не поддерживает активацию ${mode}`,
          { nodeId: node.id, mode, allowed },
        );
      }
      if (mode !== 'watch' && mode !== 'poll') continue;
      if (!meta || meta.kind !== 'TRIGGER' || !meta.manifest.supportsWatch) {
        throw badGraph(
          'GRAPH_TRIGGER_INVALID',
          `Активация ${mode} требует триггер с supportsWatch=true`,
          { nodeId: node.id },
        );
      }
    }
  }

  /** v1: не больше одного не-ручного триггера на узел (`trigger_states.node_key`, V3-05). */
  private checkV1Triggers(rawGraph: unknown): void {
    const parsed = RoutineGraphSchema.safeParse(rawGraph);
    if (!parsed.success) return;
    const warnings: string[] = [];
    const nodeKeys = new Set<string>();
    for (const trigger of parsed.data.triggers) {
      const key = trigger.sourceNodeId ?? trigger.id;
      if (nodeKeys.has(key)) {
        throw badGraph('GRAPH_TRIGGER_INVALID', 'У узла-источника может быть только один триггер', {
          triggerId: trigger.id,
          sourceNodeId: trigger.sourceNodeId,
        });
      }
      nodeKeys.add(key);
    }
    migrateGraphV1toV2(parsed.data, { onWarning: (w) => warnings.push(w) });
    const [first] = warnings;
    if (first) throw badGraph('GRAPH_TRIGGER_INVALID', first);
  }
}

type DefinitionRow = Pick<
  NodeDefinitionRow,
  'id' | 'key' | 'version' | 'kind' | 'inputPorts' | 'outputPorts'
> &
  NodeDefinitionRow;

function portList(raw: unknown): { name: string }[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.filter(
    (p): p is { name: string } =>
      typeof p === 'object' && p !== null && typeof (p as { name?: unknown }).name === 'string',
  );
}

/** Строка каталога по V3 `nodeType` (алиас встроенного узла или V3-имя сгенерированного V2-узла). */
function findDefinition(
  rows: readonly DefinitionRow[],
  nodeType: string,
  version: string,
): DefinitionRow | undefined {
  const canonical = canonicalNodeKey(nodeType);
  return (
    rows.find((r) => r.key === canonical && r.version === version) ??
    rows.find(
      (r) =>
        r.version === version &&
        resolveNodeKey(r.key, elementKindFromNodeKind(r.kind)) === nodeType,
    )
  );
}

export function catalogKeyMapOf(rows: readonly { key: string; kind: NodeKind }[]): CatalogKeyMap {
  const kinds = new Map<string, ElementKind>(
    rows.map((r) => [r.key, elementKindFromNodeKind(r.kind)]),
  );
  const byNodeType = new Map<string, string>(
    rows.map((r) => [resolveNodeKey(r.key, elementKindFromNodeKind(r.kind)), r.key]),
  );
  return {
    elementKind: (key) => kinds.get(key),
    elementKeyOf: (nodeType) => byNodeType.get(nodeType) ?? nodeType,
  };
}

function topologicalOrderOf(graph: WorkflowGraph): string[] {
  const indegree = new Map(graph.nodes.map((n) => [n.id, 0]));
  const next = new Map<string, string[]>(graph.nodes.map((n) => [n.id, []]));
  for (const e of graph.edges) {
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
    next.get(e.from)?.push(e.to);
  }
  const queue = graph.nodes.filter((n) => (indegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  const order: string[] = [];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    order.push(id);
    for (const to of next.get(id) ?? []) {
      const d = (indegree.get(to) ?? 0) - 1;
      indegree.set(to, d);
      if (d === 0) queue.push(to);
    }
  }
  return order;
}

/** `activation` TRIGGER-узла → тип/конфиг строки `trigger_states` (V2-слушатели до V3-15). */
export function triggerStateOf(activation: TriggerActivation): {
  type:
    'SCHEDULE' | 'FILE_WATCH' | 'DRIVE_CHANGES' | 'WEBHOOK' | 'CHAT_COMMAND' | 'EVENT' | 'CALENDAR';
  legacyType: TriggerSpec['type'] | null;
  config: Record<string, unknown>;
} | null {
  switch (activation.mode) {
    case 'manual':
      return null;
    case 'schedule':
      return {
        type: 'SCHEDULE',
        legacyType: 'CRON',
        config: { expr: activation.cron, tz: activation.tz },
      };
    case 'watch':
      return {
        type: 'FILE_WATCH',
        legacyType: 'FILE_WATCH',
        config: activation.debounceMs !== undefined ? { debounceMs: activation.debounceMs } : {},
      };
    case 'poll':
      return {
        type: 'DRIVE_CHANGES',
        legacyType: 'DRIVE_CHANGES',
        config: { pollSec: activation.pollSec },
      };
    case 'webhook':
      return {
        type: 'WEBHOOK',
        legacyType: null,
        config: { method: activation.method, path: activation.path },
      };
    case 'chat_command':
      return { type: 'CHAT_COMMAND', legacyType: null, config: { command: activation.command } };
    case 'event':
      return activation.channel === 'calendar'
        ? { type: 'CALENDAR', legacyType: 'CALENDAR', config: {} }
        : { type: 'EVENT', legacyType: 'EVENT', config: { channel: activation.channel } };
  }
}

/**
 * Отпечаток источника для решения о переносе `Trigger.cursor` при публикации новой версии (§6.1 #4):
 * тип активации, узел и поля, идентифицирующие источник (путь/папка/аккаунт/glob).
 */
export function computeCursorFingerprint(
  trigger: Pick<TriggerSpec, 'type' | 'sourceNodeId'>,
  sourceConfig: unknown,
): string | null {
  if (!trigger.sourceNodeId) return null;
  const cfg =
    typeof sourceConfig === 'object' && sourceConfig !== null && !Array.isArray(sourceConfig)
      ? (sourceConfig as Record<string, unknown>)
      : {};
  const identity = {
    type: trigger.type,
    sourceNodeKey: trigger.sourceNodeId,
    path: cfg['path'] ?? null,
    folderId: cfg['folderId'] ?? null,
    accountId: cfg['accountId'] ?? null,
    glob: cfg['glob'] ?? null,
  };
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
