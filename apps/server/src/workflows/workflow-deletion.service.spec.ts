import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import {
  WorkflowDeletionService,
  collectSubtreeLevelsBottomUp,
} from './workflow-deletion.service.js';
import type { WorkflowsService } from './workflows.service.js';

const TENANT = 'owner';
const ACTOR = { userId: '01937a5e-0000-7000-8000-000000000001' };

function makeMocks() {
  const order: string[] = [];
  const tx = {
    workflow: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(async () => {
        order.push('workflow.unlinkVersions');
        return { count: 1 };
      }),
      deleteMany: vi.fn(async () => {
        order.push('workflow.deleteMany');
        return { count: 1 };
      }),
    },
    folder: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      delete: vi.fn(async () => {
        order.push('folder.delete');
      }),
      deleteMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => {
        order.push(`folder.deleteMany:${where.id.in.join(',')}`);
        return { count: where.id.in.length };
      }),
    },
    workflowRun: {
      findMany: vi.fn(async () => [{ id: 'run-1' }]),
      count: vi.fn(async () => 3),
      deleteMany: vi.fn(async () => {
        order.push('workflowRun.deleteMany');
        return { count: 1 };
      }),
    },
    alert: {
      deleteMany: vi.fn(async () => {
        order.push('alert.deleteMany');
        return { count: 1 };
      }),
    },
    dedupEntry: {
      deleteMany: vi.fn(async () => {
        order.push('dedupEntry.deleteMany');
        return { count: 1 };
      }),
    },
    nodeInstance: {
      deleteMany: vi.fn(async () => {
        order.push('nodeInstance.deleteMany');
        return { count: 1 };
      }),
    },
    triggerState: {
      deleteMany: vi.fn(async () => {
        order.push('triggerState.deleteMany');
        return { count: 1 };
      }),
    },
    workflowVersion: {
      deleteMany: vi.fn(async () => {
        order.push('workflowVersion.deleteMany');
        return { count: 1 };
      }),
    },
    nodeState: {
      deleteMany: vi.fn(async () => {
        order.push('nodeState.deleteMany');
        return { count: 1 };
      }),
    },
    accessGrant: {
      deleteMany: vi.fn(async () => {
        order.push('accessGrant.deleteMany');
        return { count: 0 };
      }),
    },
  };

  const prisma = {
    workflow: tx.workflow,
    folder: tx.folder,
    $transaction: vi.fn(async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx)),
  } as unknown as PrismaService;

  const workflows = {
    notifyRoutineLifecycleChanged: vi.fn(async () => undefined),
  } as unknown as WorkflowsService;

  const audit = {
    record: vi.fn(async () => undefined),
  } as unknown as AuditService;

  const realtime = {
    publish: vi.fn(),
  } as unknown as RealtimeService;

  return {
    service: new WorkflowDeletionService(prisma, workflows, audit, realtime),
    tx,
    workflows,
    audit,
    realtime,
    order,
  };
}

describe('collectSubtreeLevelsBottomUp', () => {
  const tree = [
    { id: 'root-a', parentId: null, name: 'A' },
    { id: 'child-a1', parentId: 'root-a', name: 'A1' },
    { id: 'leaf-a1x', parentId: 'child-a1', name: 'A1X' },
    { id: 'child-a2', parentId: 'root-a', name: 'A2' },
    { id: 'root-b', parentId: null, name: 'B' },
  ];

  it('возвращает уровни поддерева от листьев к корню', () => {
    expect(collectSubtreeLevelsBottomUp(tree, 'root-a')).toEqual([
      ['leaf-a1x'],
      ['child-a1', 'child-a2'],
      ['root-a'],
    ]);
  });

  it('для всего леса группирует все уровни снизу вверх', () => {
    expect(collectSubtreeLevelsBottomUp(tree)).toEqual([
      ['leaf-a1x'],
      ['child-a1', 'child-a2'],
      ['root-a', 'root-b'],
    ]);
  });
});

describe('WorkflowDeletionService', () => {
  it('deleteWorkflow: соблюдает FK-порядок удаления, вызывает хуки, аудит и триггеры', async () => {
    const { service, tx, workflows, audit, realtime, order } = makeMocks();
    const row = { id: 'wf-1', name: 'Ч/б фото', slug: 'bw', folderId: 'f-1' };
    tx.workflow.findFirst.mockResolvedValue(row);

    const hookCalls: string[][] = [];
    service.onBeforeWorkflowsDelete(async (_tenant, ids) => {
      hookCalls.push([...ids]);
    });

    await service.deleteWorkflow(TENANT, 'wf-1', ACTOR);

    expect(hookCalls).toEqual([['wf-1']]);
    expect(order).toEqual([
      'alert.deleteMany',
      'dedupEntry.deleteMany',
      'workflowRun.deleteMany',
      'workflow.unlinkVersions',
      'nodeInstance.deleteMany',
      'triggerState.deleteMany',
      'workflowVersion.deleteMany',
      'nodeState.deleteMany',
      'accessGrant.deleteMany',
      'workflow.deleteMany',
    ]);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'workflow.delete', target: 'workflow:wf-1' }),
      expect.anything(),
    );
    expect(realtime.publish).toHaveBeenCalledWith(TENANT, 'tree.changed', {
      folderId: 'f-1',
      workflowId: 'wf-1',
    });
    expect(workflows.notifyRoutineLifecycleChanged).toHaveBeenCalledWith(TENANT, 'wf-1');
  });

  it('deleteWorkflow: несуществующий сценарий → 404 ROUTINE_NOT_FOUND', async () => {
    const { service, tx } = makeMocks();
    tx.workflow.findFirst.mockResolvedValue(null);

    await expect(service.deleteWorkflow(TENANT, 'missing', ACTOR)).rejects.toMatchObject({
      code: 'ROUTINE_NOT_FOUND',
      status: 404,
    } satisfies Partial<ElsyncError>);
  });

  it('deleteFolder без cascade: отклоняет непустую папку 409 FOLDER_NOT_EMPTY_CONFLICT', async () => {
    const { service, tx } = makeMocks();
    tx.folder.findFirst.mockResolvedValue({ id: 'f-1', tenantId: TENANT, name: 'Фото' });
    tx.folder.count.mockResolvedValue(0);
    tx.workflow.count.mockResolvedValue(2);

    await expect(service.deleteFolder(TENANT, 'f-1', ACTOR)).rejects.toMatchObject({
      code: 'FOLDER_NOT_EMPTY_CONFLICT',
      status: 409,
    } satisfies Partial<ElsyncError>);
  });

  it('deleteFolder с cascade: удаляет сценарии поддерева и папки снизу вверх', async () => {
    const { service, tx, workflows, order } = makeMocks();
    const folders = [
      { id: 'f-1', parentId: null, name: 'Фото' },
      { id: 'f-2', parentId: 'f-1', name: 'Архив' },
    ];
    tx.folder.findMany.mockResolvedValue(folders);
    tx.workflow.findMany.mockResolvedValue([{ id: 'wf-1' }, { id: 'wf-2' }]);

    await service.deleteFolder(TENANT, 'f-1', ACTOR, { cascade: true });

    expect(order).toContain('folder.deleteMany:f-2');
    expect(order).toContain('folder.deleteMany:f-1');
    expect(order.indexOf('folder.deleteMany:f-2')).toBeLessThan(
      order.indexOf('folder.deleteMany:f-1'),
    );
    expect(workflows.notifyRoutineLifecycleChanged).toHaveBeenCalledTimes(2);
  });

  it('resetProject: очищает все сценарии, запуски, дедуп и папки тенанта', async () => {
    const { service, tx, audit, realtime } = makeMocks();
    tx.workflow.findMany.mockResolvedValue([{ id: 'wf-1' }, { id: 'wf-2' }]);
    tx.folder.findMany.mockResolvedValue([
      { id: 'f-1', parentId: null, name: 'Фото' },
      { id: 'f-2', parentId: 'f-1', name: 'Вложенная' },
    ]);
    tx.workflowRun.count.mockResolvedValue(5);

    const res = await service.resetProject(TENANT, ACTOR);

    expect(res).toEqual({
      deletedFolders: 2,
      deletedWorkflows: 2,
      deletedRuns: 5,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'project.reset',
        target: `tenant:${TENANT}`,
      }),
      expect.anything(),
    );
    expect(realtime.publish).toHaveBeenCalledWith(TENANT, 'tree.changed', {});
  });
});
