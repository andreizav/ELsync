import { NODE_KEY_ALIASES } from '@elsync/shared';
import type { Prisma } from '../generated/prisma/client.js';

export interface NodeKeyMigrationSummary {
  /** Определения, переименованные на месте (key V2 → V3). */
  renamed: number;
  /** Определения V2, слитые в уже существующие V3 (ссылки перенаправлены, V2 удалено). */
  merged: number;
  /** Версии сценариев, в графе которых заменены `elementKey`. */
  graphs: number;
  /** MCP-токены, в `node_keys` которых заменены ключи. */
  mcpTokens: number;
}

function rewriteGraphKeys(graph: unknown): { graph: unknown; changed: boolean } {
  if (typeof graph !== 'object' || graph === null || !('nodes' in graph)) {
    return { graph, changed: false };
  }
  const nodes = (graph as { nodes: unknown }).nodes;
  if (!Array.isArray(nodes)) return { graph, changed: false };
  let changed = false;
  const next = nodes.map((node: unknown) => {
    if (typeof node !== 'object' || node === null) return node;
    // v1 — `elementKey`, v2 (V3-13) — `nodeType`.
    const field = 'nodeType' in node ? 'nodeType' : 'elementKey';
    const key = (node as Record<string, unknown>)[field];
    const alias = typeof key === 'string' ? NODE_KEY_ALIASES[key] : undefined;
    if (!alias) return node;
    changed = true;
    return { ...node, [field]: alias };
  });
  return { graph: { ...graph, nodes: next }, changed };
}

/**
 * V3-06: ключи встроенных узлов V2 → V3 (`NODE_KEY_ALIASES`) в данных одного tenant.
 * Идемпотентно (повтор — нули), выполняется в транзакции seed до upsert манифестов:
 * `node_definitions.key` (или слияние с уже сидированной V3-строкой), `elementKey` в графах
 * `workflow_versions`, `mcp_access_tokens.node_keys`. История (запуски, аудит, worktree) не
 * переписывается — старые ключи там читаются через алиасы.
 */
export async function migrateBuiltinNodeKeys(
  tx: Prisma.TransactionClient,
  tenantId: string,
): Promise<NodeKeyMigrationSummary> {
  const summary: NodeKeyMigrationSummary = { renamed: 0, merged: 0, graphs: 0, mcpTokens: 0 };
  const aliases = Object.entries(NODE_KEY_ALIASES);
  const legacyRows = await tx.nodeDefinition.findMany({
    where: { tenantId, key: { in: aliases.map(([from]) => from) } },
    select: { id: true, key: true, version: true },
  });
  for (const row of legacyRows) {
    const target = NODE_KEY_ALIASES[row.key];
    if (!target) continue;
    const existing = await tx.nodeDefinition.findUnique({
      where: { tenantId_key_version: { tenantId, key: target, version: row.version } },
      select: { id: true },
    });
    if (existing) {
      await tx.nodeInstance.updateMany({
        where: { tenantId, nodeDefinitionId: row.id },
        data: { nodeDefinitionId: existing.id },
      });
      await tx.worktree.updateMany({
        where: { tenantId, nodeDefinitionId: row.id },
        data: { nodeDefinitionId: existing.id },
      });
      await tx.nodeDefinition.delete({ where: { id: row.id } });
      summary.merged += 1;
    } else {
      await tx.nodeDefinition.update({ where: { id: row.id }, data: { key: target } });
      summary.renamed += 1;
    }
  }

  const versions = await tx.workflowVersion.findMany({
    where: { tenantId },
    select: { id: true, graph: true },
  });
  for (const version of versions) {
    const { graph, changed } = rewriteGraphKeys(version.graph);
    if (!changed) continue;
    await tx.workflowVersion.update({
      where: { id: version.id },
      data: { graph: graph as Prisma.InputJsonObject },
    });
    summary.graphs += 1;
  }

  const tokens = await tx.mcpAccessToken.findMany({
    where: { tenantId, nodeKeys: { hasSome: aliases.map(([from]) => from) } },
    select: { id: true, nodeKeys: true },
  });
  for (const token of tokens) {
    const nodeKeys = [...new Set(token.nodeKeys.map((k) => NODE_KEY_ALIASES[k] ?? k))];
    await tx.mcpAccessToken.update({ where: { id: token.id }, data: { nodeKeys } });
    summary.mcpTokens += 1;
  }
  return summary;
}
