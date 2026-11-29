import { defineConfig } from 'prisma/config';

/**
 * Prisma 7: URL базы — только здесь (в schema.prisma его нет). `.env` не подгружается:
 * DATABASE_URL выставляет compose / окружение. Для `prisma generate` URL не нужен.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // --conditions: @elsync/shared берётся из исходников, без предварительной сборки пакета.
    seed: 'tsx --conditions=@elsync/source prisma/seed.ts',
  },
  datasource: {
    url: process.env['DATABASE_URL'],
  },
});
