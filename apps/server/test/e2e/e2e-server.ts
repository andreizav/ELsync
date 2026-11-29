/**
 * Сервер для Playwright e2e T10 (`pnpm test:e2e:full`): настоящий AppModule на временной БД
 * elsync-dev, временный git-репозиторий и worktree, фейковый Claude CLI (сценарии e2e),
 * фейковый Google Drive и превью-инстанс отдельным процессом.
 *
 * Пишет пути временных каталогов в `E2E_STATE_FILE`, чтобы тест проверил ветки и SKILL.md.
 */
import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPrisma, prismaCliOk, requireTestEnv } from '../helpers.js';
import { E2E_ACCOUNT_EMAIL } from './fake-google.js';

const FAKE_CLAUDE = fileURLToPath(new URL('../fixtures/fake-claude-e2e.mjs', import.meta.url));
/** Собранный MCP-шлюз сервера (`pnpm --filter server build`): во временном репо его нет. */
const MCP_BIN = fileURLToPath(new URL('../../dist/mcp/stdio/main.js', import.meta.url));
const port = Number(process.env['E2E_API_PORT'] ?? 3199);
const stateFile = process.env['E2E_STATE_FILE'];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

// `prisma db seed` запускает tsx из node_modules/.bin сервера.
process.env['PATH'] =
  `${fileURLToPath(new URL('../../node_modules/.bin', import.meta.url))}${path.delimiter}${process.env['PATH'] ?? ''}`;

const adminUrl = requireTestEnv('ELSYNC_TEST_DATABASE_URL');
// Каталоги прошлых прогонов, убитых без уборки (e2e не запускаются параллельно).
for (const entry of await readdir(tmpdir())) {
  if (entry.startsWith('elsync-e2e-'))
    await rm(path.join(tmpdir(), entry), { recursive: true, force: true });
}
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'elsync-e2e-')));
const repoDir = path.join(root, 'repo');
const dbName = `elsync_e2e_${Date.now()}_${randomBytes(3).toString('hex')}`;
const databaseUrl = new URL(adminUrl);
databaseUrl.pathname = `/${dbName}`;
const admin = createPrisma(adminUrl);
// Остатки прошлых прогонов (процесс мог быть убит без уборки). e2e не запускаются параллельно.
const stale = await admin.$queryRaw<{ datname: string }[]>`
  SELECT datname FROM pg_database WHERE datname LIKE 'elsync_e2e_%'`;
for (const { datname } of stale) {
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
}
await admin.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);

async function cleanup(): Promise<void> {
  await admin
    .$executeRawUnsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
    .catch(() => undefined);
  await admin.$disconnect();
  await rm(root, { recursive: true, force: true });
}

let app: INestApplication | undefined;
try {
  // Репозиторий, из которого «работает» сервер: публикация мёржит сюда ветки worktree.
  await mkdir(path.join(repoDir, 'config', 'settings', 'definitions'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repoDir]);
  git(repoDir, 'config', 'user.name', 'Elsync E2E');
  git(repoDir, 'config', 'user.email', 'e2e@elsync.local');
  await writeFile(path.join(repoDir, 'README.md'), '# elsync e2e\n');
  await writeFile(path.join(repoDir, 'config', 'settings', 'definitions', '.gitkeep'), '');
  git(repoDir, 'add', '.');
  git(repoDir, 'commit', '-q', '-m', 'chore: init');

  prismaCliOk(['migrate', 'deploy'], databaseUrl.href);
  prismaCliOk(['db', 'seed'], databaseUrl.href);

  Object.assign(process.env, {
    DATABASE_URL: databaseUrl.href,
    REDIS_URL: requireTestEnv('ELSYNC_TEST_REDIS_URL'),
    QDRANT_URL: requireTestEnv('ELSYNC_TEST_QDRANT_URL'),
    QDRANT_API_KEY: process.env['ELSYNC_TEST_QDRANT_API_KEY'] ?? '',
    AI_WORKER_URL: 'http://127.0.0.1:18001',
    BULLMQ_PREFIX: `elsync_e2e_${randomBytes(3).toString('hex')}`,
    ELSYNC_MASTER_KEY: randomBytes(32).toString('base64'),
    ELSYNC_REPO_DIR: repoDir,
    ELSYNC_WORKTREES_DIR: path.join(root, 'worktrees'),
    ELSYNC_ARTIFACTS_DIR: path.join(root, 'artifacts'),
    ELSYNC_FS_ROOTS: path.join(root, 'files'),
    ELSYNC_API_URL: `http://127.0.0.1:${port}`,
    ELSYNC_MCP_BIN: MCP_BIN,
    LOG_LEVEL: process.env['LOG_LEVEL'] ?? 'warn',
  });
  await mkdir(process.env['ELSYNC_FS_ROOTS'] ?? '', { recursive: true });

  const { createE2eApp } = await import('./create-e2e-app.js');
  const { PrismaService } = await import('../../src/database/prisma.service.js');
  const { SecretsService } = await import('../../src/secrets/secrets.service.js');
  const { SettingsService } = await import('../../src/settings/settings.service.js');
  const { LOCAL_TENANT_ID, LOCAL_OWNER_USER_ID } =
    await import('../../src/database/seed-database.js');

  app = await createE2eApp('main');
  const prisma = app.get(PrismaService);
  const actor = { userId: LOCAL_OWNER_USER_ID };

  // Фейковый Claude CLI по умолчанию; Google-аккаунт с drive.file и OAuth-клиент в Настройках.
  await prisma.cliAgent.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
  await prisma.cliAgent.create({
    data: {
      tenantId: LOCAL_TENANT_ID,
      type: 'CLAUDE_CLI',
      binPath: FAKE_CLAUDE,
      version: '2.1.330-fake',
      isDefault: true,
      authMode: 'subscription_login',
    },
  });
  const settings = app.get(SettingsService);
  await settings.putValue(
    LOCAL_TENANT_ID,
    'google.oauth.clientId',
    'e2e-client.apps.googleusercontent.com',
    actor,
  );
  await settings.putValue(
    LOCAL_TENANT_ID,
    'google.oauth.clientSecret',
    'e2e-client-secret-value',
    actor,
  );
  const refresh = await app
    .get(SecretsService)
    .put(
      LOCAL_TENANT_ID,
      `google.oauth.refresh:${E2E_ACCOUNT_EMAIL}`,
      'e2e-refresh-token-value',
      actor,
    );
  await prisma.oAuthConnection.create({
    data: {
      tenantId: LOCAL_TENANT_ID,
      provider: 'google',
      accountEmail: E2E_ACCOUNT_EMAIL,
      scopes: ['https://www.googleapis.com/auth/drive.file', 'openid', 'email'],
      refreshSecretId: refresh.secretId,
    },
  });

  // ИИ-провайдер для Чата проекта (Anthropic Messages API замокан в create-e2e-app.ts).
  const { ProvidersService } = await import('../../src/providers/providers.service.js');
  await app.get(ProvidersService).create(
    LOCAL_TENANT_ID,
    {
      type: 'ANTHROPIC',
      name: 'Anthropic',
      apiKey: 'e2e-fake-anthropic-api-key',
      enabled: true,
    },
    actor,
  );

  await app.listen(port, '127.0.0.1');
  if (stateFile) {
    await writeFile(
      stateFile,
      JSON.stringify({
        repoDir,
        worktreesDir: process.env['ELSYNC_WORKTREES_DIR'],
        apiUrl: `http://127.0.0.1:${port}`,
      }),
    );
  }
  console.log(`E2E_READY http://127.0.0.1:${port}`);
} catch (error) {
  // Сбой старта не оставляет временную БД и каталоги.
  await cleanup();
  throw error;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // Очереди и превью могут держать закрытие: ждём не дольше 5 с, затем всё равно убираем БД.
    setTimeout(() => process.exit(1), 20_000).unref();
    const closing = app?.close() ?? Promise.resolve();
    void Promise.race([closing, new Promise((resolve) => setTimeout(resolve, 5_000))])
      .catch(() => undefined)
      .finally(cleanup)
      .finally(() => process.exit(0));
  });
}
