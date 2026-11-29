import { defineConfig } from 'vitest/config';

/** Корневые тесты инфраструктуры (compose, scripts). Пакеты тестируются своими конфигами. */
export default defineConfig({
  test: {
    include: ['docker/**/*.spec.ts', 'scripts/**/*.spec.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
