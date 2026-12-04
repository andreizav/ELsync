// pnpm ui:snap [--ticket V3-NN] [--no-build] — детерминированные скриншоты UI-First (V3-01).
// Собирает web в конфигурации `mock` (in-memory mock-API, без Postgres/Redis/Qdrant), поднимает
// статик-сервер и снимает ключевые маршруты + секции `/lab` выбранного тикета во всех состояниях
// в двух разрешениях (desktop 1440×900, mobile 390×844) → reports/ui/<ticket>/*.png.
/* global window, document -- колбэки evaluate/addInitScript исполняются в браузере */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const webDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = resolve(webDir, '../..');
const args = process.argv.slice(2).filter((a) => a !== '--');
const argValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const ticket = argValue('--ticket') ?? 'latest';
if (!/^[A-Za-z0-9._-]+$/.test(ticket)) {
  console.error(`ui:snap: недопустимый --ticket ${ticket}`);
  process.exit(2);
}
const port = Number(process.env['UI_SNAP_PORT'] ?? 4310);
const baseUrl = `http://127.0.0.1:${port}`;
const outDir = join(repoRoot, 'reports', 'ui', ticket);

/** Фиксированное «сейчас» = MOCK_NOW из testing/mock-fixtures.ts. */
const FIXED_NOW = '2026-12-01T09:30:00.000Z';
/** WORKFLOW_ID из testing/fixtures.ts (сценарий «Ч/б фото»). */
const WORKFLOW_ID = '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
const ROUTES = [
  ['workflow', `/workflows/${WORKFLOW_ID}`],
  ['overview', '/'],
  ['archive', '/archive'],
  ['alerts', '/alerts'],
  ['devices', '/devices'],
  ['publications', '/publications'],
  ['settings', '/settings'],
];
const STATES = ['populated', 'empty', 'loading', 'error'];
const VIEWPORTS = [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 390, height: 844 }],
];

if (!args.includes('--no-build')) {
  console.log('ui:snap: ng build --configuration mock …');
  const build = spawnSync('pnpm', ['exec', 'ng', 'build', '--configuration', 'mock'], {
    cwd: webDir,
    stdio: 'inherit',
  });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const server = spawn('node', ['e2e/static-server.mjs'], {
  cwd: webDir,
  env: {
    ...process.env,
    STATIC_ROOT: join(webDir, 'dist/web-mock/browser'),
    E2E_PORT: String(port),
    E2E_API_URL: '',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((ok, fail) => {
  server.stdout.on('data', (chunk) => String(chunk).includes('http://') && ok(undefined));
  server.on('exit', (code) => fail(new Error(`статик-сервер завершился (${code})`)));
});

mkdirSync(outDir, { recursive: true });
for (const file of readdirSync(outDir)) if (file.endsWith('.png')) rmSync(join(outDir, file));

const browser = await chromium.launch();
const problems = [];
let shots = 0;
try {
  for (const [vpName, viewport] of VIEWPORTS) {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
      locale: 'ru-RU',
      timezoneId: 'UTC',
      colorScheme: 'dark',
    });
    await context.addInitScript(() => {
      window.__ELSYNC_MOCK__ = { latencyMs: 0, simulateRuns: false };
    });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(FIXED_NOW));
    let current = '';
    page.on('pageerror', (e) => problems.push(`[${vpName} ${current}] pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(`[${vpName} ${current}] console.error: ${m.text()}`);
    });

    const snap = async (name, url) => {
      current = name;
      if (url !== null) await page.goto(`${baseUrl}${url}`, { waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      await page.screenshot({
        path: join(outDir, `${vpName}--${name}.png`),
        animations: 'disabled',
        caret: 'hide',
      });
      shots += 1;
    };

    for (const [name, url] of ROUTES) await snap(`route-${name}`, url);

    const ticketQuery = ticket === 'latest' ? '' : `ticket=${encodeURIComponent(ticket)}`;
    await snap('lab-overview', `/lab?${ticketQuery}`);
    const sectionIds = await page
      .locator('[data-testid="lab-section"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-section') ?? ''));

    for (const id of sectionIds) {
      for (const state of STATES) {
        current = `lab-${id}--${state}`;
        await page.goto(`${baseUrl}/lab?${ticketQuery}&section=${id}&state=${state}`, {
          waitUntil: 'networkidle',
        });
        const actual = await page
          .locator(`[data-testid="lab-section"][data-section="${id}"]`)
          .getAttribute('data-state');
        if (actual !== state) continue; // состояние не поддерживается секцией
        await snap(`lab-${id}--${state}`, null);
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
  server.kill();
}

console.log(`ui:snap: ${shots} скриншотов → ${outDir}`);
if (problems.length > 0) {
  console.warn(`ui:snap: ошибки страницы (${problems.length}):\n  ${problems.join('\n  ')}`);
}
