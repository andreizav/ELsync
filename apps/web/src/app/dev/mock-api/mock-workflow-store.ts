import type {
  Alert,
  ErrorResponse,
  Folder,
  FolderRoutineSummary,
  FolderTreeNode,
  RealtimeEventType,
  RealtimeEvents,
  ResetProjectResponse,
  RoutineDetail,
  RunView,
  Workflow,
  WorkflowDetail,
  WorkflowGraph,
  WorkflowVersion,
} from '@elsync/shared';
import { FOLDER_TREE, ROUTINE_DETAIL, WORKFLOW_DETAIL, WORKFLOW_ID } from '../../testing/fixtures';

export interface MockWorkflowError {
  status: number;
  body: ErrorResponse;
}

function cloneTree(nodes: readonly FolderTreeNode[]): FolderTreeNode[] {
  return nodes.map((node) => ({
    ...node,
    routines: node.routines.map((r) => ({ ...r, lastRun: r.lastRun ? { ...r.lastRun } : null })),
    ...(node.workflows !== undefined && {
      workflows: node.workflows.map((w) => ({
        ...w,
        lastRun: w.lastRun ? { ...w.lastRun } : null,
      })),
    }),
    children: cloneTree(node.children),
  }));
}

function collectTreeWorkflows(nodes: readonly FolderTreeNode[]): Map<string, WorkflowDetail> {
  const details = new Map<string, WorkflowDetail>();
  const walk = (list: readonly FolderTreeNode[]): void => {
    for (const folder of list) {
      for (const item of folder.workflows ?? folder.routines) {
        if (item.id === WORKFLOW_ID) {
          details.set(item.id, structuredClone(WORKFLOW_DETAIL));
        } else {
          const emptyGraph: WorkflowGraph = { schemaVersion: 2, nodes: [], edges: [] };
          const version: WorkflowVersion = {
            id: `${item.id.slice(0, -4)}0099`,
            workflowId: item.id,
            version: 1,
            status: item.status,
            graph: emptyGraph,
            gitBranch: null,
            gitCommit: null,
            createdBy: 'owner',
            createdAt: '2026-11-29T00:00:00.000Z',
          };
          details.set(item.id, {
            workflow: {
              id: item.id,
              tenantId: 'owner',
              namespace: 'default',
              folderId: folder.id,
              slug: item.slug,
              name: item.name,
              status: item.status,
              enabled: item.enabled ?? true,
              executionMode: 'auto',
              concurrency: 1,
              priority: 0,
              draftVersionId: version.id,
            },
            draftVersion: version,
            publishedVersion: item.status === 'PUBLISHED' ? version : null,
          });
        }
      }
      walk(folder.children);
    }
  };
  walk(nodes);
  if (!details.has(WORKFLOW_ID)) {
    details.set(WORKFLOW_ID, structuredClone(WORKFLOW_DETAIL));
  }
  return details;
}

/**
 * Изменяемое состояние дерева папок и сценариев для стенда `pnpm dev:ui` (`MockBackend`).
 * Поддерживает создание/переименование/удаление сценариев, каскадное удаление папок и сброс проекта.
 */
export class MockWorkflowStore {
  private tree: FolderTreeNode[] = cloneTree(FOLDER_TREE);
  private details: Map<string, WorkflowDetail> = collectTreeWorkflows(this.tree);

  constructor(
    private readonly nextId: () => string,
    private readonly runs: RunView[],
    private readonly alerts: Alert[],
    private readonly emit: <K extends RealtimeEventType>(type: K, data: RealtimeEvents[K]) => void,
  ) {}

  getTree(): FolderTreeNode[] {
    return cloneTree(this.tree);
  }

  listWorkflows(): Workflow[] {
    return [...this.details.values()].map((d) => ({ ...d.workflow }));
  }

  getWorkflow(id: string): WorkflowDetail | MockWorkflowError {
    const found = this.details.get(id);
    if (!found) {
      return {
        status: 404,
        body: { error: { code: 'ROUTINE_NOT_FOUND', message: 'mock: сценарий не найден' } },
      };
    }
    return structuredClone(found);
  }

  getRoutineLegacy(id: string): RoutineDetail | MockWorkflowError {
    if (!this.details.has(id)) {
      return {
        status: 404,
        body: { error: { code: 'ROUTINE_NOT_FOUND', message: 'mock: сценарий не найден' } },
      };
    }
    return ROUTINE_DETAIL;
  }

  createFolder(body: Record<string, unknown>): Folder | MockWorkflowError {
    const name = String(body['name'] ?? '').trim() || 'Новая папка';
    const parentId = typeof body['parentId'] === 'string' ? body['parentId'] : null;
    const id = this.nextId();
    const node: FolderTreeNode = {
      id,
      parentId,
      name,
      sortOrder: 0,
      routines: [],
      workflows: [],
      children: [],
    };
    if (parentId === null) {
      this.tree.push(node);
    } else {
      const parent = this.findFolder(this.tree, parentId);
      if (!parent) {
        return {
          status: 404,
          body: { error: { code: 'FOLDER_NOT_FOUND', message: 'mock: папка не найдена' } },
        };
      }
      parent.children.push(node);
    }
    this.emit('tree.changed', { folderId: id });
    return { id, tenantId: 'owner', parentId, name, sortOrder: 0 };
  }

  deleteFolder(id: string, cascade: boolean): null | MockWorkflowError {
    const target = this.findFolder(this.tree, id);
    if (!target) {
      return {
        status: 404,
        body: { error: { code: 'FOLDER_NOT_FOUND', message: 'mock: папка не найдена' } },
      };
    }
    const items = target.workflows ?? target.routines;
    if (!cascade && (target.children.length > 0 || items.length > 0)) {
      return {
        status: 409,
        body: {
          error: {
            code: 'FOLDER_NOT_EMPTY_CONFLICT',
            message: 'Удалить можно только пустую папку',
          },
        },
      };
    }
    const wfIds = this.collectSubtreeWorkflowIds(target);
    for (const wfId of wfIds) {
      this.purgeWorkflowData(wfId);
    }
    this.removeFolderFromList(this.tree, id);
    this.emit('tree.changed', { folderId: id });
    return null;
  }

  createWorkflow(body: Record<string, unknown>): WorkflowDetail {
    const id = this.nextId();
    const folderId =
      typeof body['folderId'] === 'string'
        ? body['folderId']
        : (this.tree[0]?.id ?? WORKFLOW_DETAIL.workflow.folderId);
    const name = String(body['name'] ?? '').trim() || 'Новый сценарий';
    const slug = String(body['slug'] ?? `wf-${id.slice(-6)}`);
    const versionId = this.nextId();
    const draftVersion: WorkflowVersion = {
      id: versionId,
      workflowId: id,
      version: 1,
      status: 'DRAFT',
      graph: { schemaVersion: 2, nodes: [], edges: [] },
      gitBranch: null,
      gitCommit: null,
      createdBy: 'owner',
      createdAt: new Date().toISOString(),
    };
    const detail: WorkflowDetail = {
      workflow: {
        ...WORKFLOW_DETAIL.workflow,
        id,
        folderId,
        slug,
        name,
        status: 'DRAFT',
        enabled: true,
        draftVersionId: versionId,
        publishedVersionId: undefined,
        worktreeJobId: undefined,
      },
      draftVersion,
      publishedVersion: null,
    };
    this.details.set(id, detail);
    const folder = this.findFolder(this.tree, folderId);
    if (folder) {
      const summary: FolderRoutineSummary = {
        id,
        name,
        slug,
        status: 'DRAFT',
        enabled: true,
        lastRun: null,
      };
      folder.routines.push(summary);
      folder.workflows?.push(summary);
    }
    this.emit('tree.changed', { folderId, workflowId: id });
    return structuredClone(detail);
  }

  updateWorkflow(id: string, patch: Record<string, unknown>): Workflow | MockWorkflowError {
    const detail = this.details.get(id);
    if (!detail) {
      return {
        status: 404,
        body: { error: { code: 'ROUTINE_NOT_FOUND', message: 'mock: сценарий не найден' } },
      };
    }
    if (typeof patch['name'] === 'string') detail.workflow.name = patch['name'];
    if (typeof patch['enabled'] === 'boolean') detail.workflow.enabled = patch['enabled'];
    this.syncSummaryInTree(this.tree, detail.workflow);
    this.emit('tree.changed', { folderId: detail.workflow.folderId, workflowId: id });
    return { ...detail.workflow };
  }

  cloneWorkflow(id: string): {
    workflow: Workflow;
    draftVersion: WorkflowVersion | null;
    missingNodes: never[];
  } {
    const source = this.details.get(id) ?? WORKFLOW_DETAIL;
    const created = this.createWorkflow({
      folderId: source.workflow.folderId,
      name: `${source.workflow.name} (копия)`,
    });
    return {
      workflow: created.workflow,
      draftVersion: created.draftVersion,
      missingNodes: [],
    };
  }

  archiveWorkflow(id: string): Workflow | MockWorkflowError {
    const detail = this.details.get(id);
    if (!detail) {
      return {
        status: 404,
        body: { error: { code: 'ROUTINE_NOT_FOUND', message: 'mock: сценарий не найден' } },
      };
    }
    detail.workflow.status = 'ARCHIVED';
    this.removeWorkflowFromTree(this.tree, id);
    this.emit('tree.changed', { folderId: detail.workflow.folderId, workflowId: id });
    return { ...detail.workflow };
  }

  deleteWorkflow(id: string): null | MockWorkflowError {
    const detail = this.details.get(id);
    if (!detail) {
      return {
        status: 404,
        body: { error: { code: 'ROUTINE_NOT_FOUND', message: 'mock: сценарий не найден' } },
      };
    }
    const folderId = detail.workflow.folderId;
    this.purgeWorkflowData(id);
    this.removeWorkflowFromTree(this.tree, id);
    this.emit('tree.changed', { folderId, workflowId: id });
    return null;
  }

  resetProject(): ResetProjectResponse {
    const deletedFolders = this.countFolders(this.tree);
    const deletedWorkflows = this.details.size;
    const deletedRuns = this.runs.length;
    this.tree = [];
    this.details.clear();
    this.runs.splice(0, this.runs.length);
    this.alerts.splice(0, this.alerts.length);
    this.emit('tree.changed', {});
    return { deletedFolders, deletedWorkflows, deletedRuns };
  }

  private purgeWorkflowData(workflowId: string): void {
    this.details.delete(workflowId);
    for (let i = this.runs.length - 1; i >= 0; i--) {
      if (this.runs[i]?.routineId === workflowId) this.runs.splice(i, 1);
    }
    for (let i = this.alerts.length - 1; i >= 0; i--) {
      if (this.alerts[i]?.routineId === workflowId) this.alerts.splice(i, 1);
    }
  }

  private findFolder(nodes: FolderTreeNode[], id: string): FolderTreeNode | null {
    for (const node of nodes) {
      if (node.id === id) return node;
      const found = this.findFolder(node.children, id);
      if (found) return found;
    }
    return null;
  }

  private removeFolderFromList(nodes: FolderTreeNode[], id: string): boolean {
    const idx = nodes.findIndex((n) => n.id === id);
    if (idx !== -1) {
      nodes.splice(idx, 1);
      return true;
    }
    return nodes.some((n) => this.removeFolderFromList(n.children, id));
  }

  private removeWorkflowFromTree(nodes: FolderTreeNode[], workflowId: string): void {
    for (const node of nodes) {
      node.routines = node.routines.filter((r) => r.id !== workflowId);
      if (node.workflows) {
        node.workflows = node.workflows.filter((w) => w.id !== workflowId);
      }
      this.removeWorkflowFromTree(node.children, workflowId);
    }
  }

  private syncSummaryInTree(nodes: FolderTreeNode[], workflow: Workflow): void {
    for (const node of nodes) {
      for (const item of node.routines) {
        if (item.id === workflow.id) {
          item.name = workflow.name;
          item.enabled = workflow.enabled;
          item.status = workflow.status;
        }
      }
      for (const item of node.workflows ?? []) {
        if (item.id === workflow.id) {
          item.name = workflow.name;
          item.enabled = workflow.enabled;
          item.status = workflow.status;
        }
      }
      this.syncSummaryInTree(node.children, workflow);
    }
  }

  private collectSubtreeWorkflowIds(node: FolderTreeNode): string[] {
    const own = (node.workflows ?? node.routines).map((w) => w.id);
    return [...own, ...node.children.flatMap((child) => this.collectSubtreeWorkflowIds(child))];
  }

  private countFolders(nodes: readonly FolderTreeNode[]): number {
    return nodes.reduce((sum, node) => sum + 1 + this.countFolders(node.children), 0);
  }
}
