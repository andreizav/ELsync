import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { QdrantClient } from '@qdrant/js-client-rest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AuditService } from '../src/audit/audit.service.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { migrateTenantToOwner } from '../src/database/tenant-migrate-owner.js';
import { CryptoService } from '../src/secrets/crypto.service.js';
import { SecretsService } from '../src/secrets/secrets.service.js';
import { SERVER_DIR } from './helpers.js';

/**
 * 🔒 V3-05: `tenant:migrate-owner` на реальной БД и Qdrant. Сценарии гоняются на собственных
 * tenant (`from`/`to`), чтобы не трогать сидированный `owner` общей тестовой БД.
 */
describe('tenant:migrate-owner (spec §8.3)', () => {
  const masterKey = randomBytes(32).toString('base64');
  const crypto = CryptoService.fromEnv({ ELSYNC_MASTER_KEY: masterKey });
  const suffix = randomBytes(3).toString('hex');
  const collection = `elsync_tenant_it_${Date.now()}_${suffix}`;
  let prisma: PrismaService;
  let qdrant: QdrantClient;

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    prisma = new PrismaService();
    qdrant = new QdrantClient({
      url: inject('qdrantUrl'),
      apiKey: inject('qdrantApiKey') || undefined,
      checkCompatibility: false,
    });
    await qdrant.createCollection(collection, { vectors: { size: 4, distance: 'Cosine' } });
  });

  afterAll(async () => {
    await qdrant?.deleteCollection(collection).catch(() => undefined);
    await prisma?.$disconnect();
    vi.unstubAllEnvs();
  });

  const secrets = (): SecretsService =>
    new SecretsService(prisma, crypto, new AuditService(prisma));

  /** Минимальный «живой» tenant V2: папка → сценарий → версия → запуск, секрет, определение узла. */
  async function seedLegacy(tenantId: string): Promise<{ secretId: string; runId: string }> {
    await prisma.tenant.create({ data: { id: tenantId, name: 'Legacy' } });
    const folder = await prisma.folder.create({ data: { tenantId, name: `F-${tenantId}` } });
    const workflow = await prisma.workflow.create({
      data: { tenantId, folderId: folder.id, slug: `wf-${tenantId}`, name: 'WF' },
    });
    const version = await prisma.workflowVersion.create({
      data: {
        tenantId,
        workflowId: workflow.id,
        version: 1,
        status: 'DRAFT',
        graph: {},
        createdBy: 'it',
      },
    });
    const runId = randomUUID();
    await prisma.workflowRun.create({
      data: {
        id: runId,
        tenantId,
        workflowId: workflow.id,
        workflowVersionId: version.id,
        triggerType: 'MANUAL',
        priority: 0,
        origin: { tenantId, namespace: `routine:${workflow.id}`, runId, sourceType: 'routine' },
      },
    });
    await prisma.executionSnapshot.create({
      data: {
        id: randomUUID(),
        tenantId,
        workflowRunId: runId,
        payload: { kind: 'text', origin: { tenantId, runId } },
      },
    });
    await prisma.nodeDefinition.create({
      data: {
        tenantId,
        key: 'image.grayscale',
        version: '1.0.0',
        kind: 'ACTION',
        origin: 'BUILTIN',
        status: 'PUBLISHED',
        name: { ru: 'Ч/б', en: 'B/W' },
        description: { ru: '', en: '' },
        configSchema: {},
        inputKinds: ['image'],
        outputKinds: ['image'],
        requiredSecrets: [],
        implementationPath: 'apps/server/src/elements/manipulator/image.grayscale/',
      },
    });
    const { secretId } = await secrets().put(tenantId, 'it.secret', 'value-0123456789', {});
    await qdrant.upsert(collection, {
      wait: true,
      points: [
        { id: randomUUID(), vector: [0.1, 0.2, 0.3, 0.4], payload: { tenant_id: tenantId } },
      ],
    });
    return { secretId, runId };
  }

  async function expectMigrated(from: string, to: string, secretId: string, runId: string) {
    expect(await prisma.tenant.findUnique({ where: { id: from } })).toBeNull();
    expect(await prisma.workflow.count({ where: { tenantId: from } })).toBe(0);
    expect(await prisma.workflow.count({ where: { tenantId: to } })).toBe(1);
    const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run).toMatchObject({ tenantId: to, origin: { tenantId: to } });
    const snap = await prisma.executionSnapshot.findFirstOrThrow({
      where: { workflowRunId: runId },
    });
    expect(snap).toMatchObject({ tenantId: to, payload: { origin: { tenantId: to } } });
    // Секрет расшифровывается с AAD нового tenant (перешифрован, не просто перенесён).
    expect((await secrets().reveal(to, secretId)).reveal()).toBe('value-0123456789');
    expect(
      await prisma.auditLog.count({ where: { tenantId: to, action: 'tenant.migrate_owner' } }),
    ).toBe(1);
    const { count } = await qdrant.count(collection, {
      filter: { must: [{ key: 'tenant_id', match: { value: to } }] },
      exact: true,
    });
    expect(count).toBe(1);
  }

  it('rename: owner ещё нет — каскад ON UPDATE, перешифровка, JSON origin, Qdrant; повтор — no-op', async () => {
    const from = `legacy-a-${suffix}`;
    const to = `owner-a-${suffix}`;
    const { secretId, runId } = await seedLegacy(from);
    const before = await prisma.secret.findUniqueOrThrow({ where: { id: secretId } });

    const dry = await migrateTenantToOwner(prisma, crypto, {
      from,
      to,
      dryRun: true,
      qdrant,
      collections: [collection],
    });
    expect(dry).toMatchObject({
      mode: 'rename',
      dryRun: true,
      secretsReencrypted: 1,
      runOriginsUpdated: 1,
      snapshotOriginsUpdated: 1,
      qdrantPoints: { [collection]: 1 },
    });
    expect(dry.rows).toMatchObject({ workflows: 1, secrets: 1, workflow_runs: 1 });
    // dry-run ничего не меняет.
    expect(await prisma.tenant.findUnique({ where: { id: from } })).not.toBeNull();

    const result = await migrateTenantToOwner(prisma, crypto, {
      from,
      to,
      qdrant,
      collections: [collection],
    });
    expect(result).toMatchObject({ mode: 'rename', secretsReencrypted: 1, conflictsDropped: 0 });
    await expectMigrated(from, to, secretId, runId);
    const after = await prisma.secret.findUniqueOrThrow({ where: { id: secretId } });
    expect(Buffer.from(after.iv).equals(Buffer.from(before.iv))).toBe(false);

    const again = await migrateTenantToOwner(prisma, crypto, {
      from,
      to,
      qdrant,
      collections: [collection],
    });
    expect(again).toMatchObject({
      mode: 'noop',
      secretsReencrypted: 0,
      qdrantPoints: { [collection]: 0 },
    });
  });

  it('merge: owner уже создан seed — сидированные дубли удаляются, строки переносятся, local удаляется', async () => {
    const from = `legacy-b-${suffix}`;
    const to = `owner-b-${suffix}`;
    const { secretId, runId } = await seedLegacy(from);
    // «seed» уже создал целевой tenant с тем же встроенным узлом (уникальный ключ конфликтует).
    await prisma.tenant.create({ data: { id: to, name: 'Owner' } });
    await prisma.nodeDefinition.create({
      data: {
        tenantId: to,
        key: 'image.grayscale',
        version: '1.0.0',
        kind: 'ACTION',
        origin: 'BUILTIN',
        status: 'PUBLISHED',
        name: { ru: 'Ч/б', en: 'B/W' },
        description: { ru: '', en: '' },
        configSchema: {},
        inputKinds: ['image'],
        outputKinds: ['image'],
        requiredSecrets: [],
        implementationPath: 'apps/server/src/elements/manipulator/image.grayscale/',
      },
    });

    const result = await migrateTenantToOwner(prisma, crypto, {
      from,
      to,
      qdrant,
      collections: [collection],
    });
    expect(result).toMatchObject({ mode: 'merge', conflictsDropped: 1, secretsReencrypted: 1 });
    await expectMigrated(from, to, secretId, runId);
    expect(await prisma.nodeDefinition.count({ where: { tenantId: to } })).toBe(1);
  });

  it('ошибка расшифровки откатывает транзакцию целиком', async () => {
    const from = `legacy-c-${suffix}`;
    const to = `owner-c-${suffix}`;
    await seedLegacy(from);
    const wrong = CryptoService.fromEnv({ ELSYNC_MASTER_KEY: randomBytes(32).toString('base64') });
    await expect(migrateTenantToOwner(prisma, wrong, { from, to })).rejects.toBeDefined();
    expect(await prisma.tenant.findUnique({ where: { id: from } })).not.toBeNull();
    expect(await prisma.tenant.findUnique({ where: { id: to } })).toBeNull();
    expect(await prisma.workflow.count({ where: { tenantId: from } })).toBe(1);
  });

  it('CLI: на БД без tenant local — no-op, печатает только счётчики', () => {
    const res = spawnSync(
      'pnpm',
      [
        'exec',
        'tsx',
        '--conditions=@elsync/source',
        'src/cli/tenant-migrate-owner.ts',
        '--dry-run',
        '--skip-qdrant',
      ],
      {
        cwd: SERVER_DIR,
        env: { ...process.env, DATABASE_URL: inject('databaseUrl'), ELSYNC_MASTER_KEY: masterKey },
        encoding: 'utf8',
      },
    );
    expect(res.status, res.stderr).toBe(0);
    const out = `${res.stdout}${res.stderr}`;
    expect(out).toContain('режим noop');
    expect(out).not.toContain(masterKey);
  });
});
