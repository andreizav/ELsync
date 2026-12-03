import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BUILTIN_ELEMENTS } from '../src/nodes/index.js';
import {
  INBOX_FOLDER_ID,
  LOCAL_OWNER_USER_ID,
  LOCAL_SERVER_DEVICE_ID,
  LOCAL_TENANT_ID,
  SEEDED_MODEL_PURPOSES,
} from '../src/database/seed-database.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { SERVER_DIR, createPrisma, prismaCli, prismaCliOk } from './helpers.js';

const migrationDirs = readdirSync(join(SERVER_DIR, 'prisma/migrations'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

/** Снимок количества сидируемых строк — для проверки идемпотентности. */
async function seededCounts(prisma: PrismaClient) {
  const tenantId = LOCAL_TENANT_ID;
  return {
    tenants: await prisma.tenant.count(),
    owners: await prisma.user.count({ where: { tenantId, isLocalOwner: true } }),
    servers: await prisma.device.count({ where: { tenantId, category: 'SERVER' } }),
    inbox: await prisma.folder.count({ where: { tenantId, name: 'Входящие', parentId: null } }),
    elements: await prisma.nodeDefinition.count({ where: { tenantId, origin: 'BUILTIN' } }),
    settings: await prisma.settingDefinition.count({ where: { tenantId } }),
    profiles: await prisma.modelProfile.count({ where: { tenantId } }),
    prices: await prisma.modelPrice.count(),
  };
}

describe('prisma migrate deploy + seed на чистой БД', () => {
  const databaseUrl = inject('databaseUrl');
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = createPrisma(databaseUrl);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('применены все миграции репозитория, схема БД совпадает с schema.prisma', async () => {
    expect(inject('migrateOutput')).toContain(`${migrationDirs.length} migration`);
    const applied = await prisma.$queryRaw<Array<{ migration_name: string }>>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`;
    expect(applied.map((row) => row.migration_name)).toEqual(migrationDirs);

    // --exit-code: 0 — расхождений нет, 2 — схема и миграции разошлись.
    prismaCliOk(
      [
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ],
      databaseUrl,
    );
    expect(prismaCliOk(['migrate', 'deploy'], databaseUrl)).toContain('No pending migrations');
  });

  it('pgvector установлен', async () => {
    const ext = await prisma.$queryRaw<
      Array<{ extname: string }>
    >`SELECT extname FROM pg_extension WHERE extname = 'vector'`;
    expect(ext).toHaveLength(1);
  });

  it('seed: tenant owner, OWNER, SERVER-устройство, «Входящие», элементы, настройки, пустые профили, без ModelPrice', async () => {
    expect(inject('seedOutput')).toContain('seed: tenant owner');

    expect(await prisma.tenant.findUnique({ where: { id: LOCAL_TENANT_ID } })).toMatchObject({
      id: 'owner',
    });
    expect(await prisma.tenant.findUnique({ where: { id: 'local' } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: LOCAL_OWNER_USER_ID } })).toMatchObject({
      tenantId: 'owner',
      role: 'OWNER',
      isLocalOwner: true,
    });
    expect(await prisma.device.findUnique({ where: { id: LOCAL_SERVER_DEVICE_ID } })).toMatchObject(
      {
        tenantId: 'owner',
        category: 'SERVER',
        networkPolicy: 'LOCAL',
      },
    );
    expect(await prisma.folder.findUnique({ where: { id: INBOX_FOLDER_ID } })).toMatchObject({
      tenantId: 'owner',
      name: 'Входящие',
      parentId: null,
    });

    const elements = await prisma.nodeDefinition.findMany({
      where: { tenantId: 'owner' },
      orderBy: { key: 'asc' },
    });
    expect(elements.map((e) => `${e.key}@${e.version}`)).toEqual(
      BUILTIN_ELEMENTS.map((e) => `${e.manifest.key}@${e.manifest.version}`).sort(),
    );
    expect(elements.every((e) => e.origin === 'BUILTIN' && e.status === 'PUBLISHED')).toBe(true);
    expect(elements.find((e) => e.key === 'image.grayscale.action')).toMatchObject({
      kind: 'ACTION',
      inputKinds: ['image'],
      implementationPath: 'apps/server/src/nodes/actions/image.grayscale.action/',
      // Манипулятор по умолчанию доступен через REST invoke и MCP (§3.2.1).
      exposeApi: true,
      exposeMcp: true,
      inputSchema: null,
    });
    expect(elements.find((e) => e.key === 'local.folder.trigger')).toMatchObject({
      exposeApi: false,
      exposeMcp: false,
    });

    const secret = await prisma.settingDefinition.findUnique({
      where: { tenantId_key: { tenantId: 'owner', key: 'google.oauth.clientSecret' } },
    });
    expect(secret).toMatchObject({ type: 'secret', origin: 'BUILTIN' });

    const profiles = await prisma.modelProfile.findMany({
      where: { tenantId: 'owner' },
      orderBy: { purpose: 'asc' },
    });
    expect(
      profiles.map((p) => ({ purpose: p.purpose, primary: p.primary, fallbacks: p.fallbacks })),
    ).toEqual(
      [...SEEDED_MODEL_PURPOSES]
        .sort()
        .map((purpose) => ({ purpose, primary: null, fallbacks: [] })),
    );

    expect(await prisma.modelPrice.count()).toBe(0);
  });

  it('повторный seed идемпотентен и не перетирает пользовательские изменения', async () => {
    await prisma.folder.update({
      where: { id: INBOX_FOLDER_ID },
      data: { name: 'Входящие (мои)' },
    });
    const before = await seededCounts(prisma);

    const rerun = prismaCli(['db', 'seed'], databaseUrl);
    expect(rerun.status, rerun.output).toBe(0);

    expect(await seededCounts(prisma)).toEqual(before);
    expect((await prisma.folder.findUnique({ where: { id: INBOX_FOLDER_ID } }))?.name).toBe(
      'Входящие (мои)',
    );
    await prisma.folder.update({ where: { id: INBOX_FOLDER_ID }, data: { name: 'Входящие' } });
  });

  it('V3-06: повторный seed переводит V2-ключи встроенных узлов в V3 (определения, графы, MCP-токены)', async () => {
    const tenantId = LOCAL_TENANT_ID;
    const v3Gray = await prisma.nodeDefinition.findUniqueOrThrow({
      where: {
        tenantId_key_version: { tenantId, key: 'image.grayscale.action', version: '1.0.0' },
      },
    });
    const legacyFields = {
      tenantId,
      kind: 'ACTION' as const,
      origin: 'BUILTIN' as const,
      status: 'PUBLISHED' as const,
      name: { ru: 'Ч/б', en: 'B/W' },
      description: { ru: '-', en: '-' },
      configSchema: {},
      inputKinds: ['image'],
      outputKinds: ['image'],
      requiredSecrets: [],
    };
    // Слияние: V3-строка уже сидирована; переименование: V3-строки этой версии нет.
    const legacyGray = await prisma.nodeDefinition.create({
      data: {
        ...legacyFields,
        key: 'image.grayscale',
        version: '1.0.0',
        implementationPath: 'apps/server/src/elements/manipulator/image.grayscale/',
      },
    });
    const legacyLlm = await prisma.nodeDefinition.create({
      data: {
        ...legacyFields,
        key: 'llm.transform',
        version: '0.9.0',
        implementationPath: 'apps/server/src/elements/manipulator/llm.transform/',
      },
    });
    const workflow = await prisma.workflow.create({
      data: { tenantId, folderId: INBOX_FOLDER_ID, slug: 'v3-06-keys', name: 'V3-06' },
    });
    const version = await prisma.workflowVersion.create({
      data: {
        tenantId,
        workflowId: workflow.id,
        version: 1,
        status: 'DRAFT',
        createdBy: 'it',
        graph: {
          schemaVersion: 1,
          nodes: [{ id: 'n1', elementKey: 'image.grayscale', elementVersion: '1.0.0' }],
          edges: [],
        },
      },
    });
    const instance = await prisma.nodeInstance.create({
      data: {
        tenantId,
        workflowId: workflow.id,
        workflowVersionId: version.id,
        nodeDefinitionId: legacyGray.id,
        nodeKey: 'n1',
        label: 'Ч/б',
        config: {},
        status: 'DRAFT',
        positionX: 0,
        positionY: 0,
      },
    });
    const token = await prisma.mcpAccessToken.create({
      data: {
        tenantId,
        kind: 'NODE',
        tokenHash: `it-v3-06-${Date.now()}`,
        nodeKeys: ['image.grayscale', 'llm.transform'],
      },
    });
    try {
      const rerun = prismaCli(['db', 'seed'], databaseUrl);
      expect(rerun.status, rerun.output).toBe(0);
      expect(rerun.output).toContain('переименовано 1, слито 1');

      expect(await prisma.nodeDefinition.findUnique({ where: { id: legacyGray.id } })).toBeNull();
      expect(
        await prisma.nodeDefinition.findUniqueOrThrow({ where: { id: legacyLlm.id } }),
      ).toMatchObject({ key: 'llm.transform.action', version: '0.9.0' });
      expect(
        await prisma.nodeInstance.findUniqueOrThrow({ where: { id: instance.id } }),
      ).toMatchObject({ nodeDefinitionId: v3Gray.id });
      expect(
        await prisma.workflowVersion.findUniqueOrThrow({ where: { id: version.id } }),
      ).toMatchObject({ graph: { nodes: [{ elementKey: 'image.grayscale.action' }] } });
      expect(
        (await prisma.mcpAccessToken.findUniqueOrThrow({ where: { id: token.id } })).nodeKeys,
      ).toEqual(['image.grayscale.action', 'llm.transform.action']);

      // Повтор — no-op.
      const again = prismaCli(['db', 'seed'], databaseUrl);
      expect(again.status, again.output).toBe(0);
      expect(again.output).toContain('переименовано 0, слито 0, графов 0, MCP-токенов 0');
    } finally {
      await prisma.mcpAccessToken.deleteMany({ where: { id: token.id } });
      await prisma.workflowVersion.deleteMany({ where: { workflowId: workflow.id } });
      await prisma.workflow.deleteMany({ where: { id: workflow.id } });
      await prisma.nodeDefinition.deleteMany({
        where: { id: { in: [legacyGray.id, legacyLlm.id] } },
      });
    }
  });

  it('V2 (U02): дефолты аддитивной миграции не меняют поведение существующих строк', async () => {
    const tenantId = LOCAL_TENANT_ID;
    const routine = await prisma.workflow.create({
      data: { tenantId, folderId: INBOX_FOLDER_ID, slug: 'u02-defaults', name: 'U02' },
    });
    const thread = await prisma.chatThread.create({
      data: { tenantId, title: 'U02', target: { type: 'cli', agent: 'claude_cli' } },
    });
    const message = await prisma.chatMessage.create({
      data: { tenantId, threadId: thread.id, role: 'user', content: 'привет' },
    });
    const instruction = await prisma.agentInstruction.create({
      data: {
        tenantId,
        chatSessionId: thread.id,
        scopeType: 'WORKFLOW',
        scopeId: routine.id,
        promptText: 'Добавь фильтр по расширению',
        targetOrchestrator: 'claude_cli',
      },
    });
    const budget = await prisma.tokenBudget.create({
      data: { tenantId, scope: 'daily', maxTokens: 100_000 },
    });
    try {
      expect(routine.enabled).toBe(true);
      expect(thread).toMatchObject({ scopeType: 'PROJECT', scopeId: null, rollingSummary: null });
      expect(message).toMatchObject({ status: 'COMPLETED', modelUsed: null, inputTokens: null });
      expect(instruction.status).toBe('QUEUED');
      expect(budget).toMatchObject({ warnRatio: 0.8, onLimitAction: 'pause' });

      // Удаление треда не удаляет инструкцию — связь обнуляется (история проброса сохраняется).
      await prisma.chatThread.delete({ where: { id: thread.id } });
      const kept = await prisma.agentInstruction.findUniqueOrThrow({
        where: { id: instruction.id },
      });
      expect(kept.chatSessionId).toBeNull();
    } finally {
      await prisma.agentInstruction.deleteMany({ where: { id: instruction.id } });
      await prisma.tokenBudget.deleteMany({ where: { id: budget.id } });
      await prisma.chatThread.deleteMany({ where: { id: thread.id } });
      await prisma.workflow.deleteMany({ where: { id: routine.id } });
    }
  });
});
