/**
 * `prisma db seed` (команда — в prisma.config.ts). Идемпотентен: entrypoint контейнера вызывает его
 * после каждого `prisma migrate deploy`, повторный запуск дублей не создаёт.
 */
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import { requireEnv } from '../src/common/elsync-error.js';
import { seedDatabase } from '../src/database/seed-database.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  SETTING_DEFINITIONS_DIR,
  loadSettingDefinitions,
} from '../src/settings/setting-definitions.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

async function main(): Promise<void> {
  const settingDefinitions = await loadSettingDefinitions(`${repoRoot}${SETTING_DEFINITIONS_DIR}`);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: requireEnv('DATABASE_URL') }),
  });
  try {
    const summary = await seedDatabase(prisma, { settingDefinitions, serverName: hostname() });
    console.log(
      `seed: tenant owner, OWNER, SERVER device, папка «Входящие»; элементов ${summary.elementDefinitions}, ` +
        `настроек ${summary.settingDefinitions}, профилей моделей ${summary.modelProfiles}; ` +
        `ключи узлов V3: переименовано ${summary.nodeKeys.renamed}, слито ${summary.nodeKeys.merged}, ` +
        `графов ${summary.nodeKeys.graphs}, MCP-токенов ${summary.nodeKeys.mcpTokens}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
