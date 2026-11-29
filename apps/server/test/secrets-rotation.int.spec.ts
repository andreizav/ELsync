import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AuditService } from '../src/audit/audit.service.js';
import { ElsyncError } from '../src/common/elsync-error.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { CryptoService } from '../src/secrets/crypto.service.js';
import { SecretsService } from '../src/secrets/secrets.service.js';
import { SERVER_DIR } from './helpers.js';

const key = (): string => randomBytes(32).toString('base64');
const TENANT = 'rotation-it';
const CLI_TENANT = 'rotation-cli-it';

describe('ротация мастер-ключа на реальной БД (secrets:rotate)', () => {
  let prisma: PrismaService;

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    prisma = new PrismaService();
    for (const id of [TENANT, CLI_TENANT]) {
      await prisma.tenant.upsert({ where: { id }, create: { id, name: id }, update: {} });
    }
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    vi.unstubAllEnvs();
  });

  const service = (crypto: CryptoService): SecretsService =>
    new SecretsService(prisma, crypto, new AuditService(prisma));

  it('перешифровывает все записи tenant новым ключом; старый ключ больше не нужен', async () => {
    const k1 = key();
    const k2 = key();
    const v1 = service(CryptoService.fromEnv({ ELSYNC_MASTER_KEY: k1 }));
    const a = await v1.put(TENANT, 'rotation.a', 'value-a-0123456789', {});
    const b = await v1.put(TENANT, 'rotation.b', 'value-b-0123456789', {});
    const before = await prisma.secret.findMany({
      where: { tenantId: TENANT },
      orderBy: { name: 'asc' },
    });
    expect(before.map((row) => row.keyVersion)).toEqual([1, 1]);

    const rotating = service(
      CryptoService.fromEnv({
        ELSYNC_MASTER_KEY: k2,
        ELSYNC_MASTER_KEY_VERSION: '2',
        ELSYNC_MASTER_KEY_PREVIOUS: k1,
      }),
    );
    const result = await rotating.rotateAll({ tenantIds: [TENANT] });
    expect(result).toEqual({ total: 2, rotated: 2, alreadyCurrent: 0, failed: [] });

    const after = await prisma.secret.findMany({
      where: { tenantId: TENANT },
      orderBy: { name: 'asc' },
    });
    expect(after.map((row) => row.keyVersion)).toEqual([2, 2]);
    after.forEach((row, i) => {
      const old = before[i];
      expect(Buffer.from(row.ciphertext).equals(Buffer.from(old?.ciphertext ?? []))).toBe(false);
      expect(Buffer.from(row.iv).equals(Buffer.from(old?.iv ?? []))).toBe(false);
      expect(row.id).toBe(old?.id);
    });

    // После ротации хватает только нового ключа.
    const v2only = service(
      CryptoService.fromEnv({ ELSYNC_MASTER_KEY: k2, ELSYNC_MASTER_KEY_VERSION: '2' }),
    );
    expect((await v2only.reveal(TENANT, a.secretId)).reveal()).toBe('value-a-0123456789');
    expect((await v2only.reveal(TENANT, b.secretId)).reveal()).toBe('value-b-0123456789');
    await expect(v1.reveal(TENANT, a.secretId)).rejects.toMatchObject({
      code: 'SECRET_KEY_UNAVAILABLE',
    });

    // Повторный запуск ничего не трогает.
    expect(await rotating.rotateAll({ tenantIds: [TENANT] })).toEqual({
      total: 2,
      rotated: 0,
      alreadyCurrent: 2,
      failed: [],
    });
    const audit = await prisma.auditLog.findMany({
      where: { tenantId: TENANT, action: 'secrets.rotate' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toEqual({ rotated: 2, keyVersion: 2 });
  });

  it('подмена шифротекста в БД → SECRET_DECRYPT_FAILED, а не мусорное значение', async () => {
    const crypto = CryptoService.fromEnv({ ELSYNC_MASTER_KEY: key() });
    const secrets = service(crypto);
    const meta = await secrets.put(TENANT, 'rotation.tamper', 'tamper-me-0123456789', {});
    const row = await prisma.secret.findUniqueOrThrow({ where: { id: meta.secretId } });
    const ciphertext = new Uint8Array(row.ciphertext);
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 0xff;
    await prisma.secret.update({ where: { id: meta.secretId }, data: { ciphertext } });
    const error: unknown = await secrets.reveal(TENANT, meta.secretId).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElsyncError);
    expect((error as ElsyncError).code).toBe('SECRET_DECRYPT_FAILED');
    await secrets.delete(TENANT, meta.secretId, {});
  });

  it('команда `pnpm secrets:rotate --tenant` перешифровывает и печатает только счётчики', async () => {
    const k1 = key();
    const k3 = key();
    const secret = 'cli-rotation-value-0123456789';
    const meta = await service(CryptoService.fromEnv({ ELSYNC_MASTER_KEY: k1 })).put(
      CLI_TENANT,
      'rotation.cli',
      secret,
      {},
    );

    const run = spawnSync('pnpm', ['run', '--silent', 'secrets:rotate', '--tenant', CLI_TENANT], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        DATABASE_URL: inject('databaseUrl'),
        ELSYNC_MASTER_KEY: k3,
        ELSYNC_MASTER_KEY_VERSION: '2',
        ELSYNC_MASTER_KEY_PREVIOUS: k1,
        CHECKPOINT_DISABLE: '1',
        LOG_LEVEL: 'info',
      },
      encoding: 'utf8',
      timeout: 120_000,
    });
    const output = `${run.stdout}${run.stderr}`;
    expect(run.status, output).toBe(0);
    expect(output).toContain('перешифровано 1');
    for (const leaked of [secret, k1, k3]) expect(output).not.toContain(leaked);

    const v3 = service(
      CryptoService.fromEnv({ ELSYNC_MASTER_KEY: k3, ELSYNC_MASTER_KEY_VERSION: '2' }),
    );
    expect((await v3.reveal(CLI_TENANT, meta.secretId)).reveal()).toBe(secret);
  });
});
