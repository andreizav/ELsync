import type { FolderTreeNode, WorkflowGraph } from '@elsync/shared';
import type { CanvasEdgeCreate } from './workflow-canvas.component';

export function findFirstWorkflowId(nodes: FolderTreeNode[]): string | null {
  for (const folder of nodes) {
    const first = (folder.workflows ?? folder.routines)[0];
    if (first) return first.id;
    const nested = findFirstWorkflowId(folder.children);
    if (nested) return nested;
  }
  return null;
}

export function withUpdatedNodeConfig(
  graph: WorkflowGraph,
  nodeId: string,
  config: Record<string, unknown>,
): WorkflowGraph {
  return {
    ...graph,
    schemaVersion: 2,
    nodes: graph.nodes.map((node) => (node.id === nodeId ? { ...node, config } : node)),
  };
}

export function withAddedEdge(graph: WorkflowGraph, edge: CanvasEdgeCreate): WorkflowGraph | null {
  const duplicate = graph.edges.some(
    (e) =>
      e.from === edge.from &&
      e.to === edge.to &&
      e.fromPort === edge.fromPort &&
      e.toPort === edge.toPort,
  );
  if (duplicate) return null;
  return {
    ...graph,
    schemaVersion: 2,
    edges: [
      ...graph.edges,
      {
        id: crypto.randomUUID(),
        from: edge.from,
        fromPort: edge.fromPort,
        to: edge.to,
        toPort: edge.toPort,
      },
    ],
  };
}

export function withoutEdge(graph: WorkflowGraph, edgeId: string): WorkflowGraph {
  return {
    ...graph,
    schemaVersion: 2,
    edges: graph.edges.filter((edge) => edge.id !== edgeId),
  };
}

export function withoutNode(graph: WorkflowGraph, nodeId: string): WorkflowGraph {
  return {
    ...graph,
    schemaVersion: 2,
    nodes: graph.nodes.filter((node) => node.id !== nodeId),
    edges: graph.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId),
  };
}

export function withMovedNodes(
  graph: WorkflowGraph,
  moves: ReadonlyArray<{ id: string; position: { x: number; y: number } }>,
): WorkflowGraph {
  const moveMap = new Map(moves.map((m) => [m.id, m.position]));
  return {
    ...graph,
    schemaVersion: 2,
    nodes: graph.nodes.map((node) => {
      const nextPos = moveMap.get(node.id);
      return nextPos ? { ...node, position: nextPos } : node;
    }),
  };
}

export function workflowStatusBadgeClass(status: string): string {
  switch (status) {
    case 'DEMO':
      return 'border border-dashed border-[var(--el-demo)] bg-[rgba(210,153,34,0.16)] text-[var(--el-demo)]';
    case 'PUBLISHED':
      return 'border border-[var(--el-success)] bg-[rgba(46,160,67,0.16)] text-[var(--el-success)]';
    default:
      return 'border border-[var(--el-border)] bg-[var(--el-bg-canvas)] text-[var(--el-text-muted)]';
  }
}

/** Счётчики портов шага добавляются к накопленным за запуск (`nodeId → port → n`). */
export function addPortCounts(
  all: Readonly<Record<string, Record<string, number>>>,
  nodeId: string,
  ports: Readonly<Record<string, number>>,
): Record<string, Record<string, number>> {
  const current = { ...(all[nodeId] ?? {}) };
  for (const [port, n] of Object.entries(ports)) current[port] = (current[port] ?? 0) + n;
  return { ...all, [nodeId]: current };
}
