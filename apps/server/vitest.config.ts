import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC нужен ради emitDecoratorMetadata: без него DI NestJS не видит типы параметров конструктора.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: {
      '@elsync/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    // Юнит-тесты без инфраструктуры; интеграционные (реальные PostgreSQL/Qdrant) — vitest.int.config.ts.
    include: ['src/**/*.spec.ts'],
    environment: 'node',
  },
});
