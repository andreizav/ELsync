import { Injectable } from '@nestjs/common';
import type { ResetProjectResponse } from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { WorkflowsService } from './workflows.service.js';

export type BeforeWorkflowsDeleteHook = (
  tenantId: string,
  workflowIds: readonly string[],
  actor: AuditActor,
) => Promise<void>;

interface FolderLink {
  id: string;
  parentId: string | null;
  name: string;
}

/**
 * Группирует узлы поддерева папок от самых глубоких листьев к корню, чтобы `deleteMany`
 * не нарушал `onDelete: Restrict` на `folders.parent_id` и уникальность `(tenant_id, parent_id, name)`.
 */
export function collectSubtreeLevelsBottomUp(
  folders: readonly FolderLink[],
  rootId?: string,
): string[][] {
  const childrenByParent = new Map<string | null, FolderLink[]>();
  const byId = new Map<string, FolderLink>();
  for (const f of folders) {
    byId.set(f.id, f);
    const list = childrenByParent.get(f.parentId) ?? [];
    list.push(f);
    childrenByParent.set(f.parentId, list);
  }

  const levels: string[][] = [];
  let frontier: FolderLink[] =
    rootId !== undefined
      ? byId.has(rootId)
        ? [byId.get(rootId) as FolderLink]
        : []
      : (childrenByParent.get(null) ?? []);

  const visited = new Set<string>();
  while (frontier.length > 0) {
    const levelIds: string[] = [];
    const nextFrontier: FolderLink[] = [];
    for (const node of frontier) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      levelIds.push(node.id);
      for (const child of childrenByParent.get(node.id) ?? []) {
        if (!visited.has(child.id)) nextFrontier.push(child);
      }
    }
    if (levelIds.length > 0) levels.push(levelIds);
    frontier = nextFrontier;
  }

  // На случай осиротевших циклов при полном сбросе проекта — добираем оставшиеся папки.
  if (rootId === undefined && visited.size < folders.length) {
    const rest = folders.filter((f) => !visited.has(f.id)).map((f) => f.id);
    if (rest.length > 0) levels.push(rest);
  }

  return levels.reverse();
}

/**
 * Удаление сценариев, папок (включая каскадное удаление поддерева) и полный сброс папок/сценариев
 * текущего проекта (`tenantId`). Соблюдает порядок внешних ключей PostgreSQL (`NoAction`/`Restrict`),
 * останавливает активные запуски/триггеры и убирает незавершённые git worktree сценариев.
 */
@Injectable()
export class WorkflowDeletionService {
  private readonly beforeDeleteHooks = new Set<BeforeWorkflowsDeleteHook>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly workflows: WorkflowsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  onBeforeWorkflowsDelete(hook: BeforeWorkflowsDeleteHook): void {
    this.beforeDeleteHooks.add(hook);
  }

  async deleteWorkflow(tenantId: string, workflowId: string, actor: AuditActor): Promise<void> {
    const existing = await this.prisma.workflow.findFirst({
      where: { id: workflowId, tenantId },
      select: { id: true, name: true, slug: true, folderId: true },
    });
    if (!existing) {
      throw new ElsyncError(
        'ROUTINE_NOT_FOUND',
        'Сценарий не найден',
        { id: workflowId },
        { status: 404 },
      );
    }

    await this.runBeforeDeleteHooks(tenantId, [workflowId], actor);

    await this.prisma.$transaction(async (tx) => {
      const current = await tx.workflow.findFirst({
        where: { id: workflowId, tenantId },
        select: { id: true, name: true, slug: true, folderId: true },
      });
      if (!current) {
        throw new ElsyncError(
          'ROUTINE_NOT_FOUND',
          'Сценарий не найден',
          { id: workflowId },
          { status: 404 },
        );
      }
      await this.deleteWorkflowsInTx(tx, tenantId, [workflowId]);
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'workflow.delete',
          target: `workflow:${workflowId}`,
          details: { name: current.name, slug: current.slug, folderId: current.folderId },
        },
        tx,
      );
    });

    this.realtime.publish(tenantId, 'tree.changed', {
      folderId: existing.folderId,
      workflowId,
    });
    await this.workflows.notifyRoutineLifecycleChanged(tenantId, workflowId);
  }

  async deleteFolder(
    tenantId: string,
    folderId: string,
    actor: AuditActor,
    options: { cascade?: boolean } = {},
  ): Promise<void> {
    const cascade = options.cascade === true;
    if (!cascade) {
      await this.deleteEmptyFolder(tenantId, folderId, actor);
      return;
    }

    const preFolders = await this.prisma.folder.findMany({
      where: { tenantId },
      select: { id: true, parentId: true, name: true },
    });
    if (!preFolders.some((f) => f.id === folderId)) {
      throw new ElsyncError(
        'FOLDER_NOT_FOUND',
        'Папка не найдена',
        { id: folderId },
        { status: 404 },
      );
    }
    const preSubtreeIds = collectSubtreeLevelsBottomUp(preFolders, folderId).flat();
    const preWorkflows = await this.prisma.workflow.findMany({
      where: { tenantId, folderId: { in: preSubtreeIds } },
      select: { id: true },
    });
    await this.runBeforeDeleteHooks(
      tenantId,
      preWorkflows.map((w) => w.id),
      actor,
    );

    const deletedWorkflowIds = await this.prisma.$transaction(async (tx) => {
      const allFolders = await tx.folder.findMany({
        where: { tenantId },
        select: { id: true, parentId: true, name: true },
      });
      const root = allFolders.find((f) => f.id === folderId);
      if (!root) {
        throw new ElsyncError(
          'FOLDER_NOT_FOUND',
          'Папка не найдена',
          { id: folderId },
          { status: 404 },
        );
      }

      const levels = collectSubtreeLevelsBottomUp(allFolders, folderId);
      const subtreeIds = levels.flat();
      const workflowsInSubtree = await tx.workflow.findMany({
        where: { tenantId, folderId: { in: subtreeIds } },
        select: { id: true },
      });
      const wfIds = workflowsInSubtree.map((w) => w.id);

      const { deletedRuns } = await this.deleteWorkflowsInTx(tx, tenantId, wfIds);
      await tx.accessGrant.deleteMany({
        where: { tenantId, scope: { in: subtreeIds.map((id) => `folder:${id}`) } },
      });
      for (const level of levels) {
        await tx.folder.deleteMany({ where: { tenantId, id: { in: level } } });
      }

      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'folder.delete',
          target: `folder:${folderId}`,
          details: {
            name: root.name,
            cascade: true,
            deletedFolders: subtreeIds.length,
            deletedWorkflows: wfIds.length,
            deletedRuns,
          },
        },
        tx,
      );
      return wfIds;
    });

    this.realtime.publish(tenantId, 'tree.changed', { folderId });
    for (const wfId of deletedWorkflowIds) {
      await this.workflows.notifyRoutineLifecycleChanged(tenantId, wfId);
    }
  }

  async resetProject(tenantId: string, actor: AuditActor): Promise<ResetProjectResponse> {
    const preWorkflows = await this.prisma.workflow.findMany({
      where: { tenantId },
      select: { id: true },
    });
    await this.runBeforeDeleteHooks(
      tenantId,
      preWorkflows.map((w) => w.id),
      actor,
    );

    const { result, deletedWorkflowIds } = await this.prisma.$transaction(async (tx) => {
      const [allWorkflows, allFolders, totalRuns] = await Promise.all([
        tx.workflow.findMany({ where: { tenantId }, select: { id: true } }),
        tx.folder.findMany({
          where: { tenantId },
          select: { id: true, parentId: true, name: true },
        }),
        tx.workflowRun.count({ where: { tenantId } }),
      ]);
      const wfIds = allWorkflows.map((w) => w.id);

      await this.deleteWorkflowsInTx(tx, tenantId, wfIds);
      // Очищаем оставшиеся алерты/запуски/дедуп тенанта, чтобы повторное создание с нуля шло чисто.
      await tx.alert.deleteMany({ where: { tenantId } });
      await tx.workflowRun.deleteMany({ where: { tenantId } });
      await tx.dedupEntry.deleteMany({ where: { tenantId } });
      await tx.accessGrant.deleteMany({
        where: {
          tenantId,
          OR: [{ scope: { startsWith: 'folder:' } }, { scope: { startsWith: 'routine:' } }],
        },
      });

      const levels = collectSubtreeLevelsBottomUp(allFolders);
      for (const level of levels) {
        await tx.folder.deleteMany({ where: { tenantId, id: { in: level } } });
      }

      const summary: ResetProjectResponse = {
        deletedFolders: allFolders.length,
        deletedWorkflows: wfIds.length,
        deletedRuns: totalRuns,
      };
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'project.reset',
          target: `tenant:${tenantId}`,
          details: summary,
        },
        tx,
      );
      return { result: summary, deletedWorkflowIds: wfIds };
    });

    this.realtime.publish(tenantId, 'tree.changed', {});
    for (const wfId of deletedWorkflowIds) {
      await this.workflows.notifyRoutineLifecycleChanged(tenantId, wfId);
    }
    return result;
  }

  private async deleteEmptyFolder(tenantId: string, id: string, actor: AuditActor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.folder.findFirst({ where: { id, tenantId } });
      if (!current) {
        throw new ElsyncError('FOLDER_NOT_FOUND', 'Папка не найдена', { id }, { status: 404 });
      }
      const [childCount, routineCount] = await Promise.all([
        tx.folder.count({ where: { tenantId, parentId: id } }),
        tx.workflow.count({ where: { tenantId, folderId: id } }),
      ]);
      if (childCount > 0 || routineCount > 0) {
        throw new ElsyncError(
          'FOLDER_NOT_EMPTY_CONFLICT',
          'Удалить можно только пустую папку',
          { id, childCount, routineCount },
          { status: 409 },
        );
      }
      await tx.accessGrant.deleteMany({ where: { tenantId, scope: `folder:${id}` } });
      await tx.folder.delete({ where: { id } });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'folder.delete',
          target: `folder:${id}`,
          details: { name: current.name },
        },
        tx,
      );
    });
    this.realtime.publish(tenantId, 'tree.changed', { folderId: id });
  }

  private async deleteWorkflowsInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    workflowIds: readonly string[],
  ): Promise<{ deletedRuns: number }> {
    if (workflowIds.length === 0) return { deletedRuns: 0 };
    const ids = [...workflowIds];

    const runs = await tx.workflowRun.findMany({
      where: { tenantId, workflowId: { in: ids } },
      select: { id: true },
    });
    const runIds = runs.map((r) => r.id);
    const namespaces = ids.flatMap((id) => [`workflow:${id}`, `routine:${id}`]);

    await tx.alert.deleteMany({
      where: {
        tenantId,
        OR: [
          { workflowId: { in: ids } },
          ...(runIds.length > 0 ? [{ workflowRunId: { in: runIds } }] : []),
        ],
      },
    });
    await tx.dedupEntry.deleteMany({
      where: {
        tenantId,
        OR: [
          { namespace: { in: namespaces } },
          ...(runIds.length > 0 ? [{ workflowRunId: { in: runIds } }] : []),
        ],
      },
    });
    // Удаление запусков каскадом удаляет workflow_run_steps, workflow_run_items и execution_snapshots.
    await tx.workflowRun.deleteMany({
      where: { tenantId, workflowId: { in: ids } },
    });

    await tx.workflow.updateMany({
      where: { tenantId, id: { in: ids } },
      data: { draftVersionId: null, publishedVersionId: null },
    });
    await tx.nodeInstance.deleteMany({
      where: { tenantId, workflowId: { in: ids } },
    });
    await tx.triggerState.deleteMany({
      where: { tenantId, workflowId: { in: ids } },
    });
    await tx.workflowVersion.deleteMany({
      where: { tenantId, workflowId: { in: ids } },
    });
    await tx.nodeState.deleteMany({
      where: { tenantId, workflowId: { in: ids } },
    });
    await tx.accessGrant.deleteMany({
      where: { tenantId, scope: { in: ids.map((id) => `routine:${id}`) } },
    });
    await tx.workflow.deleteMany({
      where: { tenantId, id: { in: ids } },
    });

    return { deletedRuns: runIds.length };
  }

  private async runBeforeDeleteHooks(
    tenantId: string,
    workflowIds: readonly string[],
    actor: AuditActor,
  ): Promise<void> {
    if (workflowIds.length === 0) return;
    for (const hook of this.beforeDeleteHooks) {
      await hook(tenantId, workflowIds, actor);
    }
  }
}
