import { randomBytes } from 'node:crypto';
import type { TestProject } from 'vitest/node';
import { createPrisma, prismaCliOk, requireTestEnv } from './helpers.js';

declare module 'vitest' {
  export interface ProvidedContext {
    /** URL временной БД этого прогона (с паролем — не логировать). */
    databaseUrl: string;
    /** Вывод `prisma migrate deploy` и `prisma db seed` на чистой БД. */
    migrateOutput: string;
    seedOutput: string;
    qdrantUrl: string;
    qdrantApiKey: string;
    redisUrl: string;
  }
}

/**
 * Создаёт чистую БД `elsync_it_<rand>` на сервере из ELSYNC_TEST_DATABASE_URL, применяет миграции
 * и seed реальным Prisma CLI, а после прогона удаляет БД. Основная БД сервера не затрагивается.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const adminUrl = requireTestEnv('ELSYNC_TEST_DATABASE_URL');
  const qdrantUrl = requireTestEnv('ELSYNC_TEST_QDRANT_URL');
  const qdrantApiKey = process.env['ELSYNC_TEST_QDRANT_API_KEY']?.trim() ?? '';
  const redisPassword = process.env['REDIS_PASSWORD']?.trim();
  const redisUrl =
    process.env['ELSYNC_TEST_REDIS_URL']?.trim() ||
    (redisPassword
      ? `redis://:${encodeURIComponent(redisPassword)}@127.0.0.1:${process.env['REDIS_PORT']?.trim() || '16379'}`
      : '');

  const dbName = `elsync_it_${Date.now()}_${randomBytes(3).toString('hex')}`;
  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${dbName}`;

  const admin = createPrisma(adminUrl);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);

  let teardownDone = false;
  const teardown = async (): Promise<void> => {
    if (teardownDone) return;
    teardownDone = true;
    try {
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    } finally {
      await admin.$disconnect();
    }
  };

  try {
    const migrateOutput = prismaCliOk(['migrate', 'deploy'], databaseUrl.href);
    const seedOutput = prismaCliOk(['db', 'seed'], databaseUrl.href);
    project.provide('databaseUrl', databaseUrl.href);
    project.provide('migrateOutput', migrateOutput);
    project.provide('seedOutput', seedOutput);
    project.provide('qdrantUrl', qdrantUrl);
    project.provide('qdrantApiKey', qdrantApiKey);
    project.provide('redisUrl', redisUrl);
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
