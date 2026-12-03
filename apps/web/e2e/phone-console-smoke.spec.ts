import { expect, test, type Page } from '@playwright/test';

/**
 * V3-11a: «Обзор» на `/` + пульт-«телефон» справа (чат и экраны) — собранный web без бэкенда
 * (REST и Socket.IO мокаются). Контекст навигации уходит в тело сообщения чата.
 */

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

/** Выключенный провайдер: его модели — не «подключённые», в пульте их нет. */
const OFF_PROVIDER = {
  ...PROVIDER,
  id: '01937a5e-00ab-7000-8000-0000000000ab',
  name: 'Demo',
  enabled: false,
};

const THREAD = {
  id: THREAD_ID,
  tenantId: 'owner',
  title: 'Что выполняется?',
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
  messageBodies: Array<Record<string, unknown>>;
}

async function mockApi(page: Page): Promise<ApiLog> {
  const log: ApiLog = { threadBodies: [], messageBodies: [] };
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
    if (path === '/providers') return reply([PROVIDER, OFF_PROVIDER]);
    // Эмбеддинг-модель провайдер отдаёт в общем списке — в выбор модели чата она не попадает.
    if (path === `/providers/${PROVIDER_ID}/models`)
      return reply([{ id: 'sonnet' }, { id: 'text-embedding-nomic-embed-text-v1.5' }]);
    if (path === `/providers/${OFF_PROVIDER.id}/models`) return reply([{ id: 'demo-model' }]);
    if (path === '/chat/threads' && req.method() === 'POST') {
      log.threadBodies.push(req.postDataJSON());
      return reply(THREAD);
    }
    if (path === `/chat/threads/${THREAD_ID}/messages` && req.method() === 'POST') {
      const body = req.postDataJSON() as Record<string, unknown>;
      log.messageBodies.push(body);
      const text = String(body['text'] ?? '');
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

const phone = (page: Page) => page.getByTestId('phone-panel');

function overflowX(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

test('«/» — обзор, справа закреплён пульт-«телефон» с общим чатом; /chat → обзор', async ({
  page,
}) => {
  const errors = collectErrors(page);
  await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('overview-page')).toBeVisible();
  await expect(page.locator('els-workflow-canvas')).toHaveCount(0);
  await expect(phone(page)).toHaveAttribute('data-mode', 'docked');
  await expect(phone(page).getByTestId('phone-frame')).toBeVisible();
  await expect(phone(page).getByTestId('phone-context')).toHaveAttribute(
    'data-surface',
    'overview',
  );
  await expect(phone(page).getByTestId('console-welcome')).toBeVisible();
  await expect(page.getByTestId('nav-rail')).toBeVisible();
  await expect(page.getByTestId('core-status-badge')).toBeVisible();

  await page.goto('/chat');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('overview-page')).toBeVisible();
  expect(errors).toEqual([]);
});

test('только подключённые чат-модели; сообщение уходит с контекстом раздела', async ({ page }) => {
  const errors = collectErrors(page);
  const log = await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  // V3-11b: модель — чип композера с меню; в меню только подключённые модели, без режимов чата.
  const chip = phone(page).getByTestId('chat-target-select');
  await expect(chip).toContainText('sonnet');
  await expect(phone(page).locator('[data-mode="FILE_WRITE"]')).toHaveCount(0);
  await chip.click();
  await expect(page.getByTestId('chat-target-option')).toHaveCount(1);
  await expect(page.getByTestId('chat-target-option')).toContainText('sonnet');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('overview-stat-models')).toContainText('1');
  await expect(phone(page).getByTestId('composer-context')).toBeVisible();

  await phone(page).locator('textarea').fill('Что сейчас выполняется?');
  await phone(page).getByTestId('chat-send').click();
  await expect(phone(page).getByTestId('chat-feed')).toContainText('Сейчас ничего не выполняется.');
  await expect(phone(page).getByTestId('msg-model-used').first()).toHaveText('sonnet');
  expect(log.threadBodies).toHaveLength(1);
  expect(Object.keys(log.threadBodies[0] as object).sort()).toEqual(['target']);
  expect(log.messageBodies[0]?.['context']).toEqual({ surface: 'overview', scopeType: 'PROJECT' });

  // Навигация переносит контекст в чат: настройки → раздел «CLI-агенты».
  await page.goto('/settings?tab=cli');
  const context = phone(page).getByTestId('phone-context');
  await expect(context).toHaveAttribute('data-surface', 'settings');
  await expect(context).toContainText('Настройки');
  await phone(page).locator('textarea').fill('Какой агент подключён?');
  await phone(page).getByTestId('chat-send').click();
  await expect.poll(() => log.messageBodies.length).toBe(2);
  expect(log.messageBodies[1]?.['context']).toEqual({
    surface: 'settings',
    scopeType: 'PROJECT',
    section: 'cli',
  });

  // Раздел настроек открывается вкладкой пульта с «Добавить настройку».
  await page.getByTestId('settings-open-in-phone').click();
  await expect(phone(page).getByTestId('phone-settings-screen')).toHaveAttribute(
    'data-section',
    'cli',
  );
  await expect(phone(page).getByTestId('add-setting-prompt')).toBeVisible();
  await phone(page).getByTestId('phone-tab-close').click();
  await expect(phone(page).getByTestId('phone-tab')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('1024 px: пульт выезжает поверх по кнопке и закрывается', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto('/');
  await expect(phone(page)).toHaveCount(0);
  await page.getByTestId('phone-toggle').click();
  await expect(phone(page)).toHaveAttribute('data-mode', 'overlay');
  await phone(page).getByTestId('phone-close').click();
  await expect(phone(page)).toHaveCount(0);
});

test('мобильный 390×844: нижняя навигация, пульт во весь экран без корпуса, без гориз. скролла', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByTestId('overview-page')).toBeVisible();
  await expect(page.getByTestId('bottom-nav')).toBeVisible();
  await expect(page.getByTestId('nav-rail')).toBeHidden();
  await expect(page.getByTestId('workspace-add-node')).toHaveCount(0);
  expect(await overflowX(page)).toBe(0);

  await page.getByTestId('bottom-phone-toggle').click();
  await expect(phone(page)).toHaveAttribute('data-mode', 'fullscreen');
  const box = await phone(page).boundingBox();
  expect(box?.width).toBe(390);
  expect(await overflowX(page)).toBe(0);
  await phone(page).getByTestId('phone-close').click();

  // Дерево сценариев — поверх контента и тоже без горизонтального скролла.
  await page.getByTestId('bottom-tree-toggle').click();
  await expect(page.getByTestId('tree-panel')).toBeVisible();
  expect(await overflowX(page)).toBe(0);
});
