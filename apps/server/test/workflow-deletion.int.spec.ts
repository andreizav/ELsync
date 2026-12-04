import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  FolderTreeNodeSchema,
  ResetProjectResponseSchema,
  type Folder,
  type WorkflowDetail,
} from '@elsync/shared';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { INBOX_FOLDER_ID, LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';

describe('HTTP удаление сценариев, папок (cascade) и сброс проекта на реальном PostgreSQL', () => {
  let app: INestApplication;
  let baseApi: string;
  let prisma: PrismaService;

  async function api(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${baseApi}${path}`, {
      method,
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  /** Навешивает запуск, шаг, снапшот, алерт и дедуп на сценарий, проверяя все NoAction-ключи. */
  async function attachRunArtifacts(workflowId: string): Promise<string> {
    const wf = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    const versionId = wf.draftVersionId ?? wf.publishedVersionId;
    if (!versionId) throw new Error('ожидалась версия сценария');
    const def = await prisma.nodeDefinition.findFirstOrThrow({
      where: { tenantId: LOCAL_TENANT_ID },
    });
    const nodeInstance = await prisma.nodeInstance.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowId,
        workflowVersionId: versionId,
        nodeDefinitionId: def.id,
        nodeKey: randomUUID(),
        label: 'Test Node',
        config: {},
        status: 'DRAFT',
        positionX: 10,
        positionY: 20,
      },
    });
    const run = await prisma.workflowRun.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowId,
        workflowVersionId: versionId,
        status: 'PAUSED_ALERT',
        target: 'MAIN',
        triggerType: 'MANUAL',
        priority: 0,
        origin: { tenantId: LOCAL_TENANT_ID, namespace: 'default' },
      },
    });
    const item = await prisma.workflowRunItem.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowRunId: run.id,
        itemKey: 'item-1',
        label: 'item-1',
        status: 'FAILED',
      },
    });
    const snap = await prisma.executionSnapshot.create({
      data: {
        id: randomUUID(),
        tenantId: LOCAL_TENANT_ID,
        workflowRunId: run.id,
        payload: { items: [] },
      },
    });
    const step = await prisma.workflowRunStep.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowRunId: run.id,
        runItemId: item.id,
        nodeInstanceId: nodeInstance.id,
        nodeKey: nodeInstance.nodeKey,
        status: 'FAILED',
        inputSnapshotId: snap.id,
      },
    });
    await prisma.alert.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        workflowRunId: run.id,
        stepId: step.id,
        workflowId,
        severity: 'error',
        title: 'Сбой шага',
        message: 'Тестовый алерт',
        actions: ['retry', 'abort_run'],
        channels: ['ui'],
      },
    });
    await prisma.dedupEntry.create({
      data: {
        tenantId: LOCAL_TENANT_ID,
        namespace: `workflow:${workflowId}`,
        dedupKey: `dedup-${run.id}`,
        status: 'DONE',
        workflowRunId: run.id,
      },
    });
    return run.id;
  }

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) throw new Error('redisUrl не задан');
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_del_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MemoryService)
      .useValue({ health: () => Promise.resolve({ status: 'ok' }) })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseApi = `${await app.getUrl()}/api/v1`;
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.folder.upsert({
      where: { id: INBOX_FOLDER_ID },
      update: {},
      create: {
        id: INBOX_FOLDER_ID,
        tenantId: LOCAL_TENANT_ID,
        name: 'Входящие',
        sortOrder: 0,
      },
    });
    await app.close();
    vi.unstubAllEnvs();
  });

  it('DELETE /workflows/:id и DELETE /routines/:id удаляют сценарий со связанными запусками и алертами', async () => {
    const folderRes = await api('POST', '/folders', { name: `DelFolder-${Date.now()}` });
    expect(folderRes.status).toBe(201);
    const folder = (await folderRes.json()) as Folder;

    const wf1Res = await api('POST', '/workflows', {
      folderId: folder.id,
      name: 'Сценарий на удаление V3',
    });
    expect(wf1Res.status).toBe(201);
    const wf1 = (await wf1Res.json()) as WorkflowDetail;
    const runId = await attachRunArtifacts(wf1.workflow.id);

    const delRes = await api('DELETE', `/workflows/${wf1.workflow.id}`);
    expect(delRes.status).toBe(204);

    expect((await api('GET', `/workflows/${wf1.workflow.id}`)).status).toBe(404);
    expect(await prisma.workflowRun.findUnique({ where: { id: runId } })).toBeNull();
    expect(await prisma.alert.count({ where: { workflowId: wf1.workflow.id } })).toBe(0);
    expect(
      await prisma.dedupEntry.count({ where: { namespace: `workflow:${wf1.workflow.id}` } }),
    ).toBe(0);

    // Проверка legacy-алиаса DELETE /routines/:id с заголовком Deprecation.
    const wf2Res = await api('POST', '/workflows', {
      folderId: folder.id,
      name: 'Сценарий через legacy alias',
    });
    const wf2 = (await wf2Res.json()) as WorkflowDetail;
    const legacyDel = await api('DELETE', `/routines/${wf2.workflow.id}`);
    expect(legacyDel.status).toBe(204);
    expect(legacyDel.headers.get('deprecation')).toBe('true');
    expect((await api('GET', `/workflows/${wf2.workflow.id}`)).status).toBe(404);
  });

  it('DELETE /folders/:id отклоняет непустую папку без cascade (409) и удаляет поддерево с cascade=true', async () => {
    const root = (await (
      await api('POST', '/folders', { name: `Root-${Date.now()}` })
    ).json()) as Folder;
    const child = (await (
      await api('POST', '/folders', { name: 'Child', parentId: root.id })
    ).json()) as Folder;
    const nestedWf = (await (
      await api('POST', '/workflows', { folderId: child.id, name: 'Вложенный сценарий' })
    ).json()) as WorkflowDetail;
    await attachRunArtifacts(nestedWf.workflow.id);

    const noCascade = await api('DELETE', `/folders/${root.id}`);
    expect(noCascade.status).toBe(409);

    const withCascade = await api('DELETE', `/folders/${root.id}?cascade=true`);
    expect(withCascade.status).toBe(204);
    expect(await prisma.folder.findUnique({ where: { id: root.id } })).toBeNull();
    expect(await prisma.folder.findUnique({ where: { id: child.id } })).toBeNull();
    expect(await prisma.workflow.findUnique({ where: { id: nestedWf.workflow.id } })).toBeNull();
  });

  it('POST /project/reset очищает все папки, сценарии и запуски проекта, сохраняя каталог узлов и аудит', async () => {
    const f = (await (
      await api('POST', '/folders', { name: `ProjReset-${Date.now()}` })
    ).json()) as Folder;
    const wf = (await (
      await api('POST', '/workflows', { folderId: f.id, name: 'Сценарий проекта' })
    ).json()) as WorkflowDetail;
    await attachRunArtifacts(wf.workflow.id);

    const resetRes = await api('POST', '/project/reset');
    expect(resetRes.status).toBe(200);
    const summary = ResetProjectResponseSchema.parse(await resetRes.json());
    expect(summary.deletedFolders).toBeGreaterThanOrEqual(1);
    expect(summary.deletedWorkflows).toBeGreaterThanOrEqual(1);
    expect(summary.deletedRuns).toBeGreaterThanOrEqual(1);

    const treeRes = await api('GET', '/folders/tree');
    expect(treeRes.status).toBe(200);
    expect(FolderTreeNodeSchema.array().parse(await treeRes.json())).toEqual([]);
    expect(
      await prisma.nodeDefinition.count({ where: { tenantId: LOCAL_TENANT_ID } }),
    ).toBeGreaterThan(0);
    expect(
      await prisma.auditLog.count({
        where: { tenantId: LOCAL_TENANT_ID, action: 'project.reset' },
      }),
    ).toBeGreaterThanOrEqual(1);
  });
});
