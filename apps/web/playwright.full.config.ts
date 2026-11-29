import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const webPort = 4301;
const apiPort = 3199;
/** Пути временного репозитория сервера (Playwright чистит test-results, поэтому — tmpdir). */
export const E2E_STATE_FILE = path.join(tmpdir(), 'elsync-e2e-full-state.json');

/**
 * Полный e2e T10 (`pnpm test:e2e:full`): настоящий сервер на стеке elsync-dev
 * (ELSYNC_TEST_DATABASE_URL / _REDIS_URL / _QDRANT_URL), фейковый Claude CLI, фейковый Google Drive,
 * превью отдельным процессом; web — собранный dist с прокси /api и /socket.io.
 */
export default defineConfig({
  testDir: 'e2e-full',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${webPort}`, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 1000 } },
    },
  ],
  webServer: [
    {
      command:
        'node --conditions=@elsync/source --import ./test/e2e/register-swc.mjs test/e2e/e2e-server.ts',
      cwd: fileURLToPath(new URL('../server/', import.meta.url)),
      url: `http://127.0.0.1:${apiPort}/api/v1/health`,
      env: { E2E_API_PORT: String(apiPort), E2E_STATE_FILE },
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'pipe',
      // SIGTERM: сервер удаляет временную БД и каталоги (по умолчанию Playwright убивает сразу).
      gracefulShutdown: { signal: 'SIGTERM', timeout: 25_000 },
    },
    {
      command: 'node e2e/static-server.mjs',
      url: `http://127.0.0.1:${webPort}`,
      env: { E2E_PORT: String(webPort), E2E_API_URL: `http://127.0.0.1:${apiPort}` },
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
