import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { INBOX_FOLDER_ID, LOCAL_TENANT_ID } from '../src/database/seed-database.js';
import { Prisma, type PrismaClient } from '../src/generated/prisma/client.js';
import { createPrisma } from './helpers.js';

const tenantId = LOCAL_TENANT_ID;

/** Ключи стабильны между версиями (§6.1): одинаковы в v1 и v2. */
const SOURCE_KEY = randomUUID();
const GRAY_KEY = randomUUID();
const TRIGGER_KEY = randomUUID();

function uniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

describe('версии рутины с одинаковыми nodeKey (§6.1)', () => {
  let prisma: PrismaClient;
  let routineId: string;
  let elementIds: { source: string; gray: string };

  beforeAll(async () => {
    prisma = createPrisma(inject('databaseUrl'));
    const elements = await prisma.nodeDefinition.findMany({
      where: { tenantId, key: { in: ['gdrive.folder.trigger', 'image.grayscale.action'] } },
    });
    const byKey = new Map(elements.map((e) => [e.key, e.id]));
    elementIds = {
      source: byKey.get('gdrive.folder.trigger') ?? '',
      gray: byKey.get('image.grayscale.action') ?? '',
    };

    const routine = await prisma.workflow.create({
      data: {
        tenantId,
        folderId: INBOX_FOLDER_ID,
        slug: `bw-photos-${Date.now()}`,
        name: 'Ч/б фото',
      },
    });
    routineId = routine.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  /** Версия графа целиком: строки RoutineVersion + NodeInstance + Edge + Trigger в одной транзакции. */
  async function saveVersion(version: number, status: 'DEMO' | 'PUBLISHED', grayConfig: object) {
    return prisma.$transaction(async (tx) => {
      const rv = await tx.workflowVersion.create({
        data: {
          tenantId,
          workflowId: routineId,
          version,
          status,
          graph: { schemaVersion: 1 },
          createdBy: 'it',
        },
      });
      const nodes = await Promise.all(
        [
          {
            nodeKey: SOURCE_KEY,
            elementDefinitionId: elementIds.source,
            label: 'Фото',
            config: { folderId: 'f1' },
            x: 0,
          },
          {
            nodeKey: GRAY_KEY,
            elementDefinitionId: elementIds.gray,
            label: 'Ч/б',
            config: grayConfig,
            x: 200,
          },
        ].map((n) =>
          tx.nodeInstance.create({
            data: {
              tenantId,
              workflowId: routineId,
              workflowVersionId: rv.id,
              nodeDefinitionId: n.elementDefinitionId,
              nodeKey: n.nodeKey,
              label: n.label,
              config: n.config,
              status,
              positionX: n.x,
              positionY: 0,
            },
          }),
        ),
      );
      await tx.edge.create({
        data: { tenantId, workflowVersionId: rv.id, fromNodeKey: SOURCE_KEY, toNodeKey: GRAY_KEY },
      });
      await tx.triggerState.create({
        data: {
          tenantId,
          workflowId: routineId,
          workflowVersionId: rv.id,
          triggerKey: TRIGGER_KEY,
          nodeKey: SOURCE_KEY,
          type: 'DRIVE_CHANGES',
          sourceNodeKey: SOURCE_KEY,
          config: { pollSec: 60 },
          cursorFingerprint: 'a'.repeat(64),
        },
      });
      return { rv, nodes };
    });
  }

  it('v1 и v2 с теми же nodeKey/triggerKey сохраняются без конфликта уникальности', async () => {
    const v1 = await saveVersion(1, 'PUBLISHED', { provider: 'local' });
    const v2 = await saveVersion(2, 'DEMO', { provider: 'local', nameTemplate: '{name}_bw{ext}' });

    await prisma.workflow.update({
      where: { id: routineId },
      data: { publishedVersionId: v1.rv.id, draftVersionId: v2.rv.id, status: 'DEMO' },
    });

    const rows = await prisma.nodeInstance.findMany({
      where: { workflowId: routineId, nodeKey: GRAY_KEY },
      include: { workflowVersion: true },
    });
    expect(rows.map((r) => r.workflowVersion.version).sort()).toEqual([1, 2]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2); // суррогатные id разные
    expect(rows.find((r) => r.workflowVersion.version === 2)?.config).toEqual({
      provider: 'local',
      nameTemplate: '{name}_bw{ext}',
    });

    const triggers = await prisma.triggerState.findMany({
      where: { workflowId: routineId, triggerKey: TRIGGER_KEY },
    });
    expect(triggers).toHaveLength(2);

    // RunStep хранит и точную версию узла, и стабильный ключ: агрегат по nodeKey идёт через версии.
    const runs = await Promise.all(
      [v1, v2].map((v) =>
        prisma.workflowRun.create({
          data: {
            tenantId,
            workflowId: routineId,
            workflowVersionId: v.rv.id,
            triggerType: 'MANUAL',
            priority: 1,
            target: v === v1 ? 'MAIN' : 'PREVIEW',
            origin: { tenantId, namespace: `routine:${routineId}`, sourceType: 'manual' },
          },
        }),
      ),
    );
    for (const [i, run] of runs.entries()) {
      const node = [v1, v2][i]?.nodes.find((n) => n.nodeKey === GRAY_KEY);
      const item = await prisma.workflowRunItem.create({
        data: {
          tenantId,
          workflowRunId: run.id,
          itemKey: 'gdrive:1',
          label: '1.jpg',
          status: 'SUCCEEDED',
        },
      });
      await prisma.workflowRunStep.create({
        data: {
          tenantId,
          workflowRunId: run.id,
          runItemId: item.id,
          nodeInstanceId: node?.id ?? '',
          nodeKey: GRAY_KEY,
          status: 'SUCCEEDED',
        },
      });
    }
    expect(await prisma.workflowRunStep.count({ where: { nodeKey: GRAY_KEY } })).toBe(2);
  });

  it('внутри одной версии nodeKey и triggerKey уникальны', async () => {
    const v3 = await saveVersion(3, 'DEMO', {});
    const duplicate = prisma.nodeInstance.create({
      data: {
        tenantId,
        workflowId: routineId,
        workflowVersionId: v3.rv.id,
        nodeDefinitionId: elementIds.gray,
        nodeKey: GRAY_KEY,
        label: 'дубль',
        config: {},
        status: 'DEMO',
        positionX: 0,
        positionY: 0,
      },
    });
    await expect(duplicate).rejects.toSatisfy(uniqueViolation);

    const duplicateTrigger = prisma.triggerState.create({
      data: {
        tenantId,
        workflowId: routineId,
        workflowVersionId: v3.rv.id,
        triggerKey: TRIGGER_KEY,
        nodeKey: SOURCE_KEY,
        type: 'MANUAL',
        config: {},
      },
    });
    await expect(duplicateTrigger).rejects.toSatisfy(uniqueViolation);

    // Номер версии рутины тоже уникален.
    await expect(saveVersion(3, 'DEMO', {})).rejects.toSatisfy(uniqueViolation);
  });

  it('ElementState привязан к (routineId, nodeKey, scope): main и preview живут рядом и не зависят от версии', async () => {
    const base = {
      tenantId,
      workflowId: routineId,
      nodeKey: SOURCE_KEY,
      key: 'drive.startPageToken',
    };
    await prisma.nodeState.create({ data: { ...base, value: { token: 'main-1' } } });
    await prisma.nodeState.create({
      data: { ...base, scope: 'preview:job-1', value: { token: 'preview-1' } },
    });

    const states = await prisma.nodeState.findMany({
      where: { workflowId: routineId, nodeKey: SOURCE_KEY },
      orderBy: { scope: 'asc' },
    });
    expect(states.map((s) => [s.scope, s.value])).toEqual([
      ['main', { token: 'main-1' }],
      ['preview:job-1', { token: 'preview-1' }],
    ]);

    await expect(
      prisma.nodeState.create({ data: { ...base, value: { token: 'dup' } } }),
    ).rejects.toSatisfy(uniqueViolation);
  });

  it('FK: узел не создаётся для несуществующей версии', async () => {
    const orphan = prisma.nodeInstance.create({
      data: {
        tenantId,
        workflowId: routineId,
        workflowVersionId: randomUUID(),
        nodeDefinitionId: elementIds.gray,
        nodeKey: randomUUID(),
        label: 'сирота',
        config: {},
        status: 'DEMO',
        positionX: 0,
        positionY: 0,
      },
    });
    await expect(orphan).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  });
});
