import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BUILTIN_ELEMENTS } from '../src/elements/index.js';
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
    elements: await prisma.elementDefinition.count({ where: { tenantId, origin: 'BUILTIN' } }),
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

  it('seed: tenant local, OWNER, SERVER-устройство, «Входящие», элементы, настройки, пустые профили, без ModelPrice', async () => {
    expect(inject('seedOutput')).toContain('seed: tenant local');

    expect(await prisma.tenant.findUnique({ where: { id: LOCAL_TENANT_ID } })).toMatchObject({
      id: 'local',
    });
    expect(await prisma.user.findUnique({ where: { id: LOCAL_OWNER_USER_ID } })).toMatchObject({
      tenantId: 'local',
      role: 'OWNER',
      isLocalOwner: true,
    });
    expect(await prisma.device.findUnique({ where: { id: LOCAL_SERVER_DEVICE_ID } })).toMatchObject(
      {
        tenantId: 'local',
        category: 'SERVER',
        networkPolicy: 'LOCAL',
      },
    );
    expect(await prisma.folder.findUnique({ where: { id: INBOX_FOLDER_ID } })).toMatchObject({
      tenantId: 'local',
      name: 'Входящие',
      parentId: null,
    });

    const elements = await prisma.elementDefinition.findMany({
      where: { tenantId: 'local' },
      orderBy: { key: 'asc' },
    });
    expect(elements.map((e) => `${e.key}@${e.version}`)).toEqual(
      BUILTIN_ELEMENTS.map((e) => `${e.manifest.key}@${e.manifest.version}`).sort(),
    );
    expect(elements.every((e) => e.origin === 'BUILTIN' && e.status === 'PUBLISHED')).toBe(true);
    expect(elements.find((e) => e.key === 'image.grayscale')).toMatchObject({
      kind: 'MANIPULATOR',
      inputKinds: ['image'],
      implementationPath: 'apps/server/src/elements/manipulator/image.grayscale/',
      // Манипулятор по умолчанию доступен через REST invoke и MCP (§3.2.1).
      exposeApi: true,
      exposeMcp: true,
      inputSchema: null,
    });
    expect(elements.find((e) => e.key === 'local.folder.source')).toMatchObject({
      exposeApi: false,
      exposeMcp: false,
    });

    const secret = await prisma.settingDefinition.findUnique({
      where: { tenantId_key: { tenantId: 'local', key: 'google.oauth.clientSecret' } },
    });
    expect(secret).toMatchObject({ type: 'secret', origin: 'BUILTIN' });

    const profiles = await prisma.modelProfile.findMany({
      where: { tenantId: 'local' },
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
});
