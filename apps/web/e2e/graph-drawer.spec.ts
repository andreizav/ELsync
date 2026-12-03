import { expect, test, type Page } from '@playwright/test';
import {
  FOLDER_TREE,
  NODE_CATALOG,
  WORKFLOW_DETAIL,
  WORKFLOW_ID,
} from '../src/app/testing/fixtures';

/** V3-10: карточка сценария в ленте пульта → выдвижной граф (split-view) → API → ⤢ холст. */

const TS = '2026-12-01T09:00:00.000Z';
const PROVIDER_ID = '01937a5e-00aa-7000-8000-0000000000aa';
const THREAD_ID = '01937a5e-00bb-7000-8000-0000000000bb';
const CLONE_ID = '01937a5e-00cc-7000-8000-0000000000c1';

const HEALTH = {
  status: 'ok',
  version: '0.1.0',
  gitCommit: null,
  publishing: false,
  components: { db: { status: 'ok' } },
};

const msg = (id: string, role: 'user' | 'assistant', content: string, cards?: unknown[]) => ({
  id,
  tenantId: 'owner',
  threadId: THREAD_ID,
  role,
  content,
  status: 'COMPLETED',
  ...(cards && { cards }),
  createdAt: TS,
});

interface ApiLog {
  patches: unknown[];
  clones: string[];
}

async function mockBackend(page: Page): Promise<ApiLog> {
  const log: ApiLog = { patches: [], clones: [] };
  const stored: unknown[] = [];
  let workflow = { ...WORKFLOW_DETAIL.workflow };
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
    const method = req.method();
    const path = new URL(req.url()).pathname.replace(/^\/api\/v1/, '');
    const reply = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return reply(HEALTH);
    if (path === '/folders/tree') return reply(FOLDER_TREE);
    if (path === '/nodes') return reply(NODE_CATALOG);
    if (path === '/providers')
      return reply([
        {
          id: PROVIDER_ID,
          type: 'ANTHROPIC',
          name: 'Anthropic',
          baseUrl: null,
          enabled: true,
          apiKey: null,
          lastCheckAt: null,
          lastCheckOk: null,
        },
      ]);
    if (path === `/providers/${PROVIDER_ID}/models`) return reply([{ id: 'sonnet' }]);
    if (path === '/chat/threads' && method === 'POST')
      return reply({
        id: THREAD_ID,
        tenantId: 'owner',
        title: 'Покажи сценарий',
        mode: 'CHAT_ONLY',
        target: { type: 'provider', providerId: PROVIDER_ID, modelId: 'sonnet' },
        createdAt: TS,
        updatedAt: TS,
      });
    if (path === `/chat/threads/${THREAD_ID}/messages` && method === 'POST') {
      const text = String((req.postDataJSON() as { text?: unknown }).text ?? '');
      const created = {
        message: msg('01937a5e-0f00-7000-8000-000000000001', 'user', text),
        reply: msg('01937a5e-0f00-7000-8000-000000000002', 'assistant', 'Вот сценарий:', [
          { type: 'workflow', workflowId: WORKFLOW_ID },
        ]),
      };
      stored.push(created.message, created.reply);
      return reply(created);
    }
    if (path === `/chat/threads/${THREAD_ID}/messages`) return reply(stored);
    if (path === `/workflows/${WORKFLOW_ID}` && method === 'PATCH') {
      const body = req.postDataJSON() as Record<string, unknown>;
      log.patches.push(body);
      workflow = { ...workflow, ...body };
      return reply(workflow);
    }
    if (path === `/workflows/${WORKFLOW_ID}`) return reply({ ...WORKFLOW_DETAIL, workflow });
    if (path === `/workflows/${WORKFLOW_ID}/clone` && method === 'POST') {
      log.clones.push(WORKFLOW_ID);
      return reply({
        workflow: { ...workflow, id: CLONE_ID, name: 'Ч/б фото (копия)', status: 'DRAFT' },
        draftVersion: WORKFLOW_DETAIL.draftVersion,
        missingNodes: [],
      });
    }
    return reply(method === 'GET' ? [] : {});
  });
  return log;
}

test('карточка сценария → split-view графа → вкл/выкл и клон через API → ⤢ холст и обратно', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || /FF\d{4}/.test(m.text())) errors.push(m.text());
  });
  const log = await mockBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('overview-page')).toBeVisible();
  await expect(page.locator('[data-node-id]')).toHaveCount(0);

  // V3-11a: карточки сценариев — на обзоре; граф открывается split-view рядом с ним.
  const card = page.getByTestId('overview-page').getByTestId('workflow-card');
  await expect(card.getByTestId('workflow-card-name')).toHaveText(WORKFLOW_DETAIL.workflow.name);

  await card.getByTestId('workflow-card-show-graph').click();
  const drawer = page.getByTestId('workflow-graph-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('[data-node-id]')).toHaveCount(3);
  // Split 50/50: обзор слева остаётся видимым, граф справа (пульт — своей колонкой).
  const pane = await page.getByTestId('console-graph-pane').boundingBox();
  const feed = await page
    .getByTestId('overview-page')
    .locator(':scope > div')
    .first()
    .boundingBox();
  expect(pane && feed && feed.x < pane.x).toBe(true);
  expect(Math.abs((pane?.width ?? 0) - (feed?.width ?? 0))).toBeLessThan(80);

  await drawer.getByTestId('graph-drawer-enabled').uncheck();
  await expect.poll(() => log.patches).toEqual([{ enabled: false }]);
  await drawer.getByTestId('graph-drawer-clone').click();
  await expect.poll(() => log.clones).toEqual([WORKFLOW_ID]);

  await drawer.getByTestId('graph-drawer-fullscreen').click();
  await expect(page).toHaveURL(new RegExp(`/workflows/${WORKFLOW_ID}$`));
  await expect(page.locator('els-workflow-canvas [data-node-id]')).toHaveCount(3);

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('overview-page')).toBeVisible();
  expect(errors).toEqual([]);
});

test('мобильный 390×844: граф — полноэкранный лист без горизонтального скролла', async ({
  page,
}) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('workflow-card-show-graph').click();
  const pane = page.getByTestId('console-graph-pane');
  await expect(pane).toBeVisible();
  const box = await pane.boundingBox();
  expect(box?.width).toBe(390);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
  await page.getByTestId('graph-drawer-close').click();
  await expect(pane).toHaveCount(0);
});

test('чат в пульте: карточка сценария → холст; выбор узла → экран узла и контекст NODE', async ({
  page,
}) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const phone = page.getByTestId('phone-panel');
  await phone.locator('textarea').fill('Покажи сценарий Ч/б фото');
  await phone.getByRole('button', { name: 'Отправить' }).click();
  await phone.getByTestId('workflow-card-show-graph').click();
  await expect(page).toHaveURL(new RegExp(`/workflows/${WORKFLOW_ID}$`));
  await expect(phone.getByTestId('phone-context')).toHaveAttribute('data-surface', 'workflow');

  await page.locator('els-workflow-canvas [data-node-id]').first().click();
  await expect(phone.getByTestId('phone-context')).toHaveAttribute('data-surface', 'node');
  await expect(phone.getByTestId('phone-node-screen')).toBeVisible();
  await expect(phone.getByTestId('phone-tab')).toHaveCount(2);
  await phone.getByTestId('phone-node-ask').click();
  await expect(phone.getByTestId('chat-feed')).toBeVisible();
});
