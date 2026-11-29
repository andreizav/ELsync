import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

export const SERVER_DIR = fileURLToPath(new URL('../', import.meta.url));
const PRISMA_BIN = fileURLToPath(new URL('../node_modules/.bin/prisma', import.meta.url));

export function createPrisma(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export interface CliResult {
  status: number | null;
  output: string;
}

/** Реальный Prisma CLI против указанной БД (URL передаётся только через env, в вывод не попадает). */
export function prismaCli(args: readonly string[], databaseUrl: string): CliResult {
  const result = spawnSync(PRISMA_BIN, args, {
    cwd: SERVER_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: '1' },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

/** То же, но падает с выводом команды, если она завершилась не с ожидаемым кодом. */
export function prismaCliOk(
  args: readonly string[],
  databaseUrl: string,
  expectedStatus = 0,
): string {
  const { status, output } = prismaCli(args, databaseUrl);
  if (status !== expectedStatus) {
    throw new Error(
      `prisma ${args.join(' ')} → код ${String(status)} (ожидался ${expectedStatus}):\n${output}`,
    );
  }
  return output;
}

export function requireTestEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} не задан. Интеграционные тесты идут на изолированном стеке, например:\n` +
        '  COMPOSE_PROJECT_NAME=elsync-dev POSTGRES_PORT=15432 REDIS_PORT=16379 QDRANT_PORT=16333 \\\n' +
        '    docker compose --env-file <env> -f docker/docker-compose.yml up -d postgres redis qdrant\n' +
        '  ELSYNC_TEST_DATABASE_URL=postgresql://elsync:<pwd>@127.0.0.1:15432/elsync \\\n' +
        '  ELSYNC_TEST_QDRANT_URL=http://127.0.0.1:16333 ELSYNC_TEST_QDRANT_API_KEY=<key> pnpm test:int',
    );
  }
  return value;
}
