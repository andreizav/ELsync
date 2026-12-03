import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  RoutineGraphSchema,
  type ElementManifest,
  type GraphNode,
  type RoutineGraph,
  type TriggerSpec,
  canonicalNodeKey,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { NodeRegistry } from '../nodes/node-registry.service.js';

export interface ValidatedGraphNodeMeta {
  elementDefinitionId: string;
  manifest: ElementManifest;
  config: unknown;
}

export interface ValidatedRoutineGraph {
  graph: RoutineGraph;
  topologicalOrder: string[];
  nodesByKey: Map<string, ValidatedGraphNodeMeta>;
}

/**
 * Валидатор графа рутины (§4.2):
 * - структурная валидация `RoutineGraphSchema`;
 * - наличие всех `elementKey@elementVersion` в каталоге;
 * - DAG (без циклов, топологическая сортировка);
 * - запрет join-узлов в Фазе 1 (`inDegree <= 1`, только fan-out);
 * - согласованность видов (SOURCE/MANIPULATOR/RECEIVER) и `inputKinds`/`outputKinds` + `preserveIncomingKind`;
 * - проверка `config` каждого узла по `configSchema`;
 * - проверка реактивных триггеров (`supportsWatch`).
 */
@Injectable()
export class GraphValidatorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: NodeRegistry,
  ) {}

  async validate(
    tenantId: string,
    rawGraph: unknown,
    options: { mode?: 'draft' | 'strict' } = {},
  ): Promise<ValidatedRoutineGraph> {
    const mode = options.mode ?? 'strict';
    const parsed = RoutineGraphSchema.safeParse(rawGraph);
    if (!parsed.success) {
      throw new ElsyncError(
        'GRAPH_VALIDATION_FAILED',
        'Граф рутины не соответствует схеме RoutineGraph',
        {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
        { status: 400 },
      );
    }
    const graph = parsed.data;

    const nodesByKey = new Map<string, ValidatedGraphNodeMeta>();
    const nodeMap = new Map<string, GraphNode>();

    for (const node of graph.nodes) {
      nodeMap.set(node.id, node);
      const def = await this.prisma.nodeDefinition.findUnique({
        where: {
          tenantId_key_version: {
            tenantId,
            key: canonicalNodeKey(node.elementKey),
            version: node.elementVersion,
          },
        },
      });
      if (!def) {
        throw new ElsyncError(
          'GRAPH_ELEMENT_NOT_FOUND',
          `Элемент ${node.elementKey}@${node.elementVersion} не найден в каталоге`,
          { nodeId: node.id, elementKey: node.elementKey, elementVersion: node.elementVersion },
          { status: 400 },
        );
      }
      const catalogItem = this.registry.toCatalogItem(def);
      let validatedConfig: unknown;
      if (mode === 'strict') {
        validatedConfig = this.registry.validateConfig(
          catalogItem.manifest,
          node.config,
          'GRAPH_NODE_CONFIG_INVALID',
        );
      } else {
        try {
          validatedConfig = this.registry.validateConfig(
            catalogItem.manifest,
            node.config,
            'GRAPH_NODE_CONFIG_INVALID',
          );
        } catch {
          // В черновике (DRAFT) разрешаем положить узел на холст с пустой или неполной конфигурацией.
          validatedConfig =
            typeof node.config === 'object' && node.config !== null && !Array.isArray(node.config)
              ? node.config
              : {};
        }
      }
      nodesByKey.set(node.id, {
        elementDefinitionId: def.id,
        manifest: catalogItem.manifest,
        config: validatedConfig,
      });
    }

    const inDegree = new Map<string, number>();
    const outgoing = new Map<string, string[]>();
    for (const node of graph.nodes) {
      inDegree.set(node.id, 0);
      outgoing.set(node.id, []);
    }

    for (const edge of graph.edges) {
      inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
      outgoing.get(edge.from)?.push(edge.to);
    }

    // Топологическая сортировка и проверка циклов (Kahn)
    const remainingIn = new Map(inDegree);
    const queue: string[] = [];
    for (const node of graph.nodes) {
      if ((remainingIn.get(node.id) ?? 0) === 0) queue.push(node.id);
    }
    const topologicalOrder: string[] = [];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      topologicalOrder.push(id);
      for (const target of outgoing.get(id) ?? []) {
        const deg = (remainingIn.get(target) ?? 0) - 1;
        remainingIn.set(target, deg);
        if (deg === 0) queue.push(target);
      }
    }
    if (topologicalOrder.length !== graph.nodes.length) {
      throw new ElsyncError(
        'GRAPH_CYCLE_DETECTED',
        'Граф рутины содержит цикл (должен быть DAG)',
        undefined,
        { status: 400 },
      );
    }

    // Запрет join-узлов в Фазе 1 (только fan-out, §4.2 #4) и топология видов узлов
    for (const node of graph.nodes) {
      const meta = nodesByKey.get(node.id);
      if (!meta) continue;
      const inDeg = inDegree.get(node.id) ?? 0;
      const outDeg = outgoing.get(node.id)?.length ?? 0;

      if (inDeg > 1) {
        throw new ElsyncError(
          'GRAPH_JOIN_NOT_SUPPORTED',
          `Узел ${node.id} имеет более одного входа; join-узлы в Фазе 1 запрещены (§4.2)`,
          { nodeId: node.id },
          { status: 400 },
        );
      }
      if (meta.manifest.kind === 'SOURCE' && inDeg > 0) {
        throw new ElsyncError(
          'GRAPH_TOPOLOGY_INVALID',
          `Источник ${node.label} не может иметь входящих рёбер`,
          { nodeId: node.id },
          { status: 400 },
        );
      }
      if (meta.manifest.kind === 'RECEIVER' && outDeg > 0) {
        throw new ElsyncError(
          'GRAPH_TOPOLOGY_INVALID',
          `Приёмник ${node.label} не может иметь исходящих рёбер`,
          { nodeId: node.id },
          { status: 400 },
        );
      }
      if (mode === 'strict' && meta.manifest.kind !== 'SOURCE' && inDeg === 0) {
        throw new ElsyncError(
          'GRAPH_TOPOLOGY_INVALID',
          `Узел ${node.label} (${meta.manifest.kind}) должен быть связан с источником`,
          { nodeId: node.id },
          { status: 400 },
        );
      }
    }

    // Совместимость типов данных на рёбрах и preserveIncomingKind (§4.2 #6)
    for (const edge of graph.edges) {
      const fromMeta = nodesByKey.get(edge.from);
      const toMeta = nodesByKey.get(edge.to);
      const toNode = nodeMap.get(edge.to);
      if (!fromMeta || !toMeta || !toNode) continue;

      const common = fromMeta.manifest.outputKinds.filter((k) =>
        toMeta.manifest.inputKinds.includes(k),
      );
      if (common.length === 0) {
        throw new ElsyncError(
          'GRAPH_KIND_MISMATCH',
          `Несовместимые типы данных на ребре ${fromMeta.manifest.key} → ${toMeta.manifest.key}`,
          {
            edgeId: edge.id,
            fromKinds: fromMeta.manifest.outputKinds,
            toKinds: toMeta.manifest.inputKinds,
          },
          { status: 400 },
        );
      }

      const preserve =
        toMeta.manifest.kind === 'RECEIVER' &&
        (toNode.preserveIncomingKind ?? toMeta.manifest.preserveIncomingKindDefault ?? true);
      if (preserve) {
        const unsupported = fromMeta.manifest.outputKinds.filter(
          (k) => !toMeta.manifest.inputKinds.includes(k),
        );
        if (unsupported.length > 0) {
          throw new ElsyncError(
            'GRAPH_KIND_MISMATCH',
            `Приёмник ${toMeta.manifest.key} с preserveIncomingKind=true не поддерживает виды: ${unsupported.join(', ')}`,
            { edgeId: edge.id, unsupported },
            { status: 400 },
          );
        }
      }
    }

    // Валидация триггеров
    // V3 (🔒 V3-05): состояние триггера уникально по (workflowVersionId, nodeKey), где
    // nodeKey = sourceNodeId ?? id — у одного узла-источника не больше одного триггера.
    const triggerNodeKeys = new Set<string>();
    for (const trigger of graph.triggers) {
      const nodeKey = trigger.sourceNodeId ?? trigger.id;
      if (triggerNodeKeys.has(nodeKey)) {
        throw new ElsyncError(
          'GRAPH_TRIGGER_INVALID',
          'У узла-источника может быть только один триггер',
          { triggerId: trigger.id, sourceNodeId: trigger.sourceNodeId },
          { status: 400 },
        );
      }
      triggerNodeKeys.add(nodeKey);
    }
    for (const trigger of graph.triggers) {
      if (trigger.type === 'FILE_WATCH' || trigger.type === 'DRIVE_CHANGES') {
        const sourceId = trigger.sourceNodeId;
        const meta = sourceId ? nodesByKey.get(sourceId) : undefined;
        if (!meta || meta.manifest.kind !== 'SOURCE' || !meta.manifest.supportsWatch) {
          throw new ElsyncError(
            'GRAPH_TRIGGER_INVALID',
            `Триггер ${trigger.type} требует источник с supportsWatch=true`,
            { triggerId: trigger.id, sourceNodeId: sourceId },
            { status: 400 },
          );
        }
      }
    }

    return { graph, topologicalOrder, nodesByKey };
  }
}

/**
 * Отпечаток источника для решения о переносе `Trigger.cursor` при публикации новой версии (§6.1 #4).
 */
export function computeCursorFingerprint(
  trigger: TriggerSpec,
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
