import { expect, test, type Page } from '@playwright/test';

/** V3-09: Chat-First пульт на `/` — собранный web без бэкенда (REST и Socket.IO мокаются). */

const TS = '2026-12-01T09:00:00.000Z';
const PROVIDER_ID = '01937a5e-00aa-7000-8000-0000000000aa';
const THREAD_ID = '01937a5e-00bb-7000-8000-0000000000bb';

const HEALTH = {
  status: 'ok',
  version: '0.1.0',
  gitCommit: null,
  publishing: false,
  components: { db: { status: 'ok' } },
};

const PROVIDER = {
  id: PROVIDER_ID,
  type: 'ANTHROPIC',
  name: 'Anthropic',
  baseUrl: null,
  enabled: true,
  apiKey: null,
  lastCheckAt: null,
  lastCheckOk: null,
};

const THREAD = {
  id: THREAD_ID,
  tenantId: 'owner',
  title: 'Что выполняется?',
  mode: 'CHAT_ONLY',
  target: { type: 'provider', providerId: PROVIDER_ID, modelId: 'sonnet' },
  createdAt: TS,
  updatedAt: TS,
};

const msg = (id: string, role: 'user' | 'assistant', content: string) => ({
  id,
  tenantId: 'owner',
  threadId: THREAD_ID,
  role,
  content,
  status: 'COMPLETED',
  ...(role === 'assistant' && { modelUsed: 'sonnet' }),
  createdAt: TS,
});

interface ApiLog {
  threadBodies: unknown[];
}

async function mockApi(page: Page): Promise<ApiLog> {
  const log: ApiLog = { threadBodies: [] };
  const stored: unknown[] = [];
  // Engine.IO v4 / Socket.IO v5: рукопожатие и подключение к namespace /realtime без событий.
  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    ws.send(
      `0${JSON.stringify({ sid: 'e2e', upgrades: [], pingInterval: 25_000, pingTimeout: 20_000, maxPayload: 1_000_000 })}`,
    );
    ws.onMessage((message) => {
      const text = String(message);
      if (text.startsWith('40/realtime'))
        ws.send(`40/realtime,${JSON.stringify({ sid: 'e2e-ns' })}`);
      else if (text === '2') ws.send('3');
    });
  });
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api\/v1/, '');
    const reply = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return reply(HEALTH);
    if (path === '/providers') return reply([PROVIDER]);
    if (path === `/providers/${PROVIDER_ID}/models`) return reply([{ id: 'sonnet' }]);
    if (path === '/chat/threads' && req.method() === 'POST') {
      log.threadBodies.push(req.postDataJSON());
      return reply(THREAD);
    }
    if (path === `/chat/threads/${THREAD_ID}/messages` && req.method() === 'POST') {
      const text = String((req.postDataJSON() as { text?: unknown }).text ?? '');
      const created = {
        message: msg('01937a5e-0f00-7000-8000-000000000001', 'user', text),
        reply: msg(
          '01937a5e-0f00-7000-8000-000000000002',
          'assistant',
          'Сейчас ничего не выполняется.',
        ),
      };
      stored.push(created.message, created.reply);
      return reply(created);
    }
    if (path === `/chat/threads/${THREAD_ID}/messages`) return reply(stored);
    return reply(req.method() === 'GET' ? [] : {});
  });
  return log;
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

test('«/» открывает пульт, а не холст; /chat → пульт', async ({ page }) => {
  const errors = collectErrors(page);
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByTestId('command-chat-page')).toBeVisible();
  await expect(page.getByTestId('console-welcome')).toBeVisible();
  await expect(page.locator('[data-node-id]')).toHaveCount(0);
  await expect(page.locator('els-workflow-canvas')).toHaveCount(0);
  await expect(page.getByTestId('nav-rail')).toBeVisible();
  await expect(page.getByTestId('core-status-badge')).toBeVisible();

  await page.goto('/chat');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('command-chat-page')).toBeVisible();
  expect(errors).toEqual([]);
});

test('сообщение из пульта получает ответ; тред — строгим V2-телом', async ({ page }) => {
  const errors = collectErrors(page);
  const log = await mockApi(page);
  await page.goto('/');
  await expect(page.getByTestId('chat-target-select')).toContainText('Anthropic: sonnet');
  await expect(page.getByTestId('active-model')).toContainText('Anthropic: sonnet');

  const input = page.locator('textarea').last();
  await input.fill('Что сейчас выполняется?');
  await page.getByRole('button', { name: 'Отправить' }).last().click();

  await expect(page.getByTestId('chat-feed')).toContainText('Сейчас ничего не выполняется.');
  await expect(page.getByTestId('msg-model-used').first()).toHaveText('sonnet');
  expect(log.threadBodies).toHaveLength(1);
  expect(Object.keys(log.threadBodies[0] as object).sort()).toEqual(['mode', 'target']);
  expect(errors).toEqual([]);
});

test('мобильный 390×844: нижняя навигация, без горизонтального скролла', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByTestId('command-chat-page')).toBeVisible();
  await expect(page.getByTestId('bottom-nav')).toBeVisible();
  await expect(page.getByTestId('nav-rail')).toBeHidden();
  await expect(page.getByTestId('catalog-dropdowns')).toBeHidden();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);

  // Дерево сценариев — поверх контента и тоже без горизонтального скролла.
  await page.getByTestId('bottom-tree-toggle').click();
  await expect(page.getByTestId('tree-panel')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
});
