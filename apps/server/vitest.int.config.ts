import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

/**
 * Интеграционные тесты на реальных PostgreSQL и Qdrant из docker-compose (testcontainers не используем).
 * Нужны ELSYNC_TEST_DATABASE_URL и ELSYNC_TEST_QDRANT_URL (+ ELSYNC_TEST_QDRANT_API_KEY) — см. test/global-setup.ts.
 * Каждый прогон работает во временной БД и временных коллекциях и удаляет их за собой.
 * Плагины и алиасы — из юнит-конфига; `include` заменяется, а не склеивается (как сделал бы mergeConfig).
 */
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['test/**/*.int.spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
