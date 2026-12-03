import { Injectable } from '@nestjs/common';
import type {
  CreateFolderRequest,
  Folder,
  FolderRoutineSummary,
  FolderTreeNode,
  RunStatus,
  UpdateFolderRequest,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';

@Injectable()
export class FoldersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  async getTree(tenantId: string): Promise<FolderTreeNode[]> {
    const [folders, routines, runs] = await Promise.all([
      this.prisma.folder.findMany({
        where: { tenantId },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.workflow.findMany({
        where: { tenantId, status: { not: 'ARCHIVED' } },
        orderBy: { name: 'asc' },
      }),
      this.prisma.workflowRun.findMany({
        where: { tenantId },
        orderBy: { queuedAt: 'desc' },
        select: { id: true, workflowId: true, status: true, queuedAt: true, finishedAt: true },
      }),
    ]);

    const latestRunByRoutine = new Map<string, FolderRoutineSummary['lastRun']>();
    for (const run of runs) {
      if (!latestRunByRoutine.has(run.workflowId)) {
        latestRunByRoutine.set(run.workflowId, {
          id: run.id,
          status: run.status as RunStatus,
          queuedAt: run.queuedAt.toISOString(),
          finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
        });
      }
    }

    const nodes = new Map<string, FolderTreeNode>();
    for (const f of folders) {
      nodes.set(f.id, {
        id: f.id,
        parentId: f.parentId,
        name: f.name,
        sortOrder: f.sortOrder,
        routines: [],
        workflows: [],
        children: [],
      });
    }

    for (const r of routines) {
      const summary: FolderRoutineSummary = {
        id: r.id,
        name: r.name,
        slug: r.slug,
        status: r.status,
        enabled: r.enabled,
        lastRun: latestRunByRoutine.get(r.id) ?? null,
      };
      const folderNode = nodes.get(r.folderId);
      folderNode?.routines.push(summary);
      folderNode?.workflows?.push(summary);
    }

    const roots: FolderTreeNode[] = [];
    for (const node of nodes.values()) {
      const parent = node.parentId ? nodes.get(node.parentId) : undefined;
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }
    return roots;
  }

  async create(tenantId: string, body: CreateFolderRequest, actor: AuditActor): Promise<Folder> {
    const parentId = body.parentId ?? null;
    const row = await this.prisma.$transaction(async (tx) => {
      if (parentId !== null) {
        const parent = await tx.folder.findFirst({ where: { id: parentId, tenantId } });
        if (!parent) {
          throw new ElsyncError(
            'FOLDER_NOT_FOUND',
            'Родительская папка не найдена',
            { parentId },
            { status: 404 },
          );
        }
      }
      await this.assertUniqueSiblingName(tx, tenantId, parentId, body.name);
      const created = await tx.folder.create({
        data: {
          tenantId,
          parentId,
          name: body.name,
          sortOrder: body.sortOrder ?? 0,
        },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'folder.create',
          target: `folder:${created.id}`,
          details: { name: created.name, parentId: created.parentId },
        },
        tx,
      );
      return created;
    });

    this.realtime.publish(tenantId, 'tree.changed', { folderId: row.id });
    return row;
  }

  async update(
    tenantId: string,
    id: string,
    body: UpdateFolderRequest,
    actor: AuditActor,
  ): Promise<Folder> {
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await tx.folder.findFirst({ where: { id, tenantId } });
      if (!current) {
        throw new ElsyncError('FOLDER_NOT_FOUND', 'Папка не найдена', { id }, { status: 404 });
      }
      const nextParentId = body.parentId !== undefined ? body.parentId : current.parentId;
      const nextName = body.name ?? current.name;

      if (nextParentId !== null) {
        if (nextParentId === id) {
          throw new ElsyncError(
            'FOLDER_CYCLE_INVALID',
            'Папку нельзя переместить саму в себя',
            { id },
            { status: 400 },
          );
        }
        await this.assertNotDescendant(tx, tenantId, id, nextParentId);
      }
      if (nextName !== current.name || nextParentId !== current.parentId) {
        await this.assertUniqueSiblingName(tx, tenantId, nextParentId, nextName, id);
      }

      const updated = await tx.folder.update({
        where: { id },
        data: {
          ...(body.name !== undefined && { name: body.name }),
          ...(body.parentId !== undefined && { parentId: body.parentId }),
          ...(body.sortOrder !== undefined && { sortOrder: body.sortOrder }),
        },
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'folder.update',
          target: `folder:${id}`,
          details: { name: updated.name, parentId: updated.parentId },
        },
        tx,
      );
      return updated;
    });

    this.realtime.publish(tenantId, 'tree.changed', { folderId: row.id });
    return row;
  }

  async delete(tenantId: string, id: string, actor: AuditActor): Promise<void> {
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

  private async assertUniqueSiblingName(
    tx: Prisma.TransactionClient,
    tenantId: string,
    parentId: string | null,
    name: string,
    excludeId?: string,
  ): Promise<void> {
    const dup = await tx.folder.findFirst({
      where: {
        tenantId,
        parentId,
        name,
        ...(excludeId !== undefined && { id: { not: excludeId } }),
      },
      select: { id: true },
    });
    if (dup) {
      throw new ElsyncError(
        'FOLDER_EXISTS',
        `Папка «${name}» уже существует на этом уровне`,
        { name, parentId },
        { status: 409 },
      );
    }
  }

  private async assertNotDescendant(
    tx: Prisma.TransactionClient,
    tenantId: string,
    folderId: string,
    targetParentId: string,
  ): Promise<void> {
    let cursor: string | null = targetParentId;
    while (cursor !== null) {
      if (cursor === folderId) {
        throw new ElsyncError(
          'FOLDER_CYCLE_INVALID',
          'Папку нельзя переместить внутрь её дочерней папки',
          { folderId, targetParentId },
          { status: 400 },
        );
      }
      const parentRow: { parentId: string | null } | null = await tx.folder.findFirst({
        where: { id: cursor, tenantId },
        select: { parentId: true },
      });
      if (!parentRow) {
        throw new ElsyncError(
          'FOLDER_NOT_FOUND',
          'Целевая папка не найдена',
          { targetParentId },
          { status: 404 },
        );
      }
      cursor = parentRow.parentId;
    }
  }
}
