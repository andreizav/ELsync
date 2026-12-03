/**
 * `pnpm --filter server tenant:migrate-owner [--dry-run] [--skip-qdrant]` (spec §8.3, 🔒 V3-05).
 * Порядок наката: `pg_dump` → `prisma migrate deploy` (DDL `v3_domain_rename`) → `--dry-run` → запуск
 * → старт сервера. Нужны DATABASE_URL, ELSYNC_MASTER_KEY (+ VERSION/PREVIOUS как у сервера), для
 * Qdrant — QDRANT_URL (+ QDRANT_API_KEY). Печатает только счётчики. Повторный запуск — no-op.
 */
import { parseArgs } from 'node:util';
import { QdrantClient } from '@qdrant/js-client-rest';
import { PrismaService } from '../database/prisma.service.js';
import { migrateTenantToOwner } from '../database/tenant-migrate-owner.js';
import { createLogger } from '../logging/logger.js';
import { CryptoService } from '../secrets/crypto.service.js';

const logger = createLogger({ name: 'tenant-migrate-owner' });

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      'skip-qdrant': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  const crypto = CryptoService.fromEnv();
  const qdrantUrl = process.env['QDRANT_URL']?.trim();
  const qdrant =
    !values['skip-qdrant'] && qdrantUrl
      ? new QdrantClient({
          url: qdrantUrl,
          apiKey: process.env['QDRANT_API_KEY']?.trim() || undefined,
          timeout: 30_000,
          checkCompatibility: false,
        })
      : undefined;
  if (!qdrant && !values['skip-qdrant']) {
    logger.error('QDRANT_URL не задан: укажите его или явно --skip-qdrant');
    return 1;
  }
  const prisma = new PrismaService();
  try {
    const result = await migrateTenantToOwner(prisma, crypto, {
      dryRun: values['dry-run'],
      ...(qdrant && { qdrant }),
    });
    const moved = Object.values(result.rows).reduce((a, b) => a + b, 0);
    logger.info(
      result,
      `tenant:migrate-owner${result.dryRun ? ' (dry-run)' : ''}: режим ${result.mode}, строк ${moved}, ` +
        `секретов перешифровано ${result.secretsReencrypted}, дублей owner удалено ${result.conflictsDropped}, ` +
        `origin запусков ${result.runOriginsUpdated}, снапшотов ${result.snapshotOriginsUpdated}`,
    );
    return 0;
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    logger.fatal(error instanceof Error ? error : { error }, 'tenant:migrate-owner: сбой (откат)');
    process.exitCode = 1;
  },
);
