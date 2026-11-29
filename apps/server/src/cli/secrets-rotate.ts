/**
 * `pnpm --filter server secrets:rotate` (§13.2): перешифровывает все секреты текущим мастер-ключом.
 *   1. ELSYNC_MASTER_KEY_PREVIOUS=<старый ключ>, ELSYNC_MASTER_KEY=<новый>, ELSYNC_MASTER_KEY_VERSION=<N+1>;
 *   2. запустить команду (сервер может работать: он читает обе версии);
 *   3. после успеха убрать ELSYNC_MASTER_KEY_PREVIOUS и перезапустить сервер.
 * `--tenant <id>` (можно несколько раз) — только указанные tenant.
 * Печатает только счётчики; код выхода 1, если хоть одна запись не перешифрована.
 */
import { parseArgs } from 'node:util';
import { AuditService } from '../audit/audit.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { createLogger } from '../logging/logger.js';
import { CryptoService } from '../secrets/crypto.service.js';
import { SecretsService } from '../secrets/secrets.service.js';

const logger = createLogger({ name: 'secrets-rotate' });

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { tenant: { type: 'string', multiple: true } },
    allowPositionals: false,
  });
  const crypto = CryptoService.fromEnv();
  const prisma = new PrismaService();
  try {
    const secrets = new SecretsService(prisma, crypto, new AuditService(prisma));
    const result = await secrets.rotateAll(values.tenant ? { tenantIds: values.tenant } : {});
    logger.info(
      {
        keyVersion: crypto.currentKeyVersion,
        total: result.total,
        rotated: result.rotated,
        alreadyCurrent: result.alreadyCurrent,
        failed: result.failed,
      },
      `secrets:rotate: перешифровано ${result.rotated}, уже на v${crypto.currentKeyVersion}: ${result.alreadyCurrent}, ошибок: ${result.failed.length}`,
    );
    return result.failed.length === 0 ? 0 : 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    logger.fatal(error instanceof Error ? error : { error }, 'secrets:rotate: сбой');
    process.exitCode = 1;
  },
);
