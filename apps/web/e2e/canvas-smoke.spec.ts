import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import {
  FOLDER_TREE,
  NODE_BW,
  NODE_CATALOG,
  NODE_RECEIVER,
  NODE_SOURCE,
  RUN_ID,
  WORKFLOW_DETAIL,
  WORKFLOW_ID,
} from '../src/app/testing/fixtures';

/** Диагностики @foblex/flow имеют вид FF1011 и т.п. — их в консоли быть не должно. */
const FOBLEX_DIAGNOSTIC = /FF\d{4}/;

const HEALTH = {
  status: 'ok',
  version: '0.1.0',
  gitCommit: null,
  publishing: false,
  components: { db: { status: 'ok' } },
};

/** REST без бэкенда: ответы по контрактам, всё прочее — пустой список. */
async function mockApi(page: Page): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const path = pathname.replace(/^\/api\/v1/, '');
    const body =
      path === '/health'
        ? HEALTH
        : path === '/folders/tree'
          ? FOLDER_TREE
          : path === '/nodes'
            ? NODE_CATALOG
            : path === `/workflows/${WORKFLOW_ID}`
              ? WORKFLOW_DETAIL
              : [];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

/**
 * Минимальный сервер Engine.IO v4 / Socket.IO v5 для namespace /realtime: рукопожатие,
 * подтверждение подключения к namespace и отправка событий в браузер.
 */
async function mockRealtime(page: Page): Promise<{ emit: (type: string, data: unknown) => void }> {
  let socket: WebSocketRoute | null = null;
  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    socket = ws;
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
  return {
    emit(type, data) {
      const envelope = { type, ts: new Date().toISOString(), tenantId: 'owner', data };
      socket?.send(`42/realtime,${JSON.stringify([type, envelope])}`);
    },
  };
}

test('холст сценария из 3 узлов без FFxxxx и console.error', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' || FOBLEX_DIAGNOSTIC.test(text)) {
      problems.push(`[console.${message.type()}] ${text}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`[pageerror] ${error.message}`));

  await mockApi(page);
  const realtime = await mockRealtime(page);
  await page.goto(`/routines/${WORKFLOW_ID}`);
  await expect(page).toHaveURL(new RegExp(`/workflows/${WORKFLOW_ID}$`));

  const nodes = page.locator('[data-node-id]');
  await expect(nodes).toHaveCount(3);
  await expect(page.locator(`[data-node-id="${NODE_BW}"]`)).toHaveClass(/els-flow-node--demo/);
  await expect(page.locator('[data-testid="core-status-badge"]')).toBeVisible();

  // Счётчики узлов — из события workflow.run.progress через Socket.IO.
  await expect
    .poll(() => page.evaluate(() => document.querySelectorAll('[data-node-id]').length))
    .toBe(3);
  realtime.emit('workflow.run.progress', {
    workflowRunId: RUN_ID,
    status: 'RUNNING',
    itemsTotal: 100,
    itemsDone: 42,
    itemsFailed: 0,
    perNode: {
      [NODE_SOURCE]: { done: 43, failed: 0 },
      [NODE_BW]: { done: 42, failed: 0 },
      [NODE_RECEIVER]: { done: 42, failed: 0 },
    },
  });
  await expect(
    page.locator(`[data-node-id="${NODE_SOURCE}"] [data-testid="node-counter"]`),
  ).toContainText('43 / 100');

  // Даём @foblex/flow дорисовать соединения и мини-карту: поздние FFxxxx тоже ловим.
  await page.waitForTimeout(500);
  expect(problems).toEqual([]);
});

test('оверлеи Material непрозрачны (cdk-overlay-pane, панель меню)', async ({ page }) => {
  await mockApi(page);
  await mockRealtime(page);
  await page.goto(`/workflows/${WORKFLOW_ID}`);
  await page.locator('[data-testid="language-switcher"]').click();

  const pane = page.locator('.cdk-overlay-pane').first();
  await expect(pane).toBeVisible();
  // Проверяем итоговое состояние после анимации открытия меню (opacity 0 → 1).
  await expect
    .poll(() => pane.evaluate((el) => el.getAnimations({ subtree: true }).length))
    .toBe(0);
  const styles = await pane.evaluate((el) => {
    const pick = (node: Element) => {
      const css = getComputedStyle(node);
      return {
        background: css.backgroundColor,
        opacity: css.opacity,
        backdrop: css.backdropFilter,
      };
    };
    const panel = el.querySelector('.mat-mdc-menu-panel');
    return { pane: pick(el), panel: panel ? pick(panel) : null };
  });
  // --el-bg-overlay = #1C2128 без прозрачности (§14.1).
  for (const css of [styles.pane, styles.panel]) {
    expect(css).toEqual({ background: 'rgb(28, 33, 40)', opacity: '1', backdrop: 'none' });
  }
});

test('переключение языка RU → EN меняет интерфейс и lang документа', async ({ page }) => {
  await mockApi(page);
  await mockRealtime(page);
  await page.goto(`/workflows/${WORKFLOW_ID}`);
  await expect(page.getByTestId('nav-workflows')).toHaveAttribute('aria-label', 'Сценарии');

  await page.locator('[data-testid="language-switcher"]').click();
  await page.getByRole('menuitem').nth(1).click();

  await expect(page.getByTestId('nav-workflows')).toHaveAttribute('aria-label', 'Workflows');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(
    page.locator(`[data-node-id="${NODE_SOURCE}"] [data-testid="node-status-badge"]`),
  ).toHaveText('Published');
});

test('удаление сценария, каскадное удаление папки и очистка проекта через диалог подтверждения', async ({
  page,
}) => {
  const calls: string[] = [];
  let tree = structuredClone(FOLDER_TREE);

  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api\/v1/, '');
    calls.push(`${req.method()} ${path}${url.search}`);

    if (req.method() === 'DELETE' && path === `/workflows/${WORKFLOW_ID}`) {
      tree = tree.map((f) => ({
        ...f,
        routines: f.routines.filter((r) => r.id !== WORKFLOW_ID),
        workflows: f.workflows?.filter((w) => w.id !== WORKFLOW_ID),
      }));
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    if (req.method() === 'DELETE' && path === `/folders/${FOLDER_TREE[0]?.id}`) {
      tree = tree.filter((f) => f.id !== FOLDER_TREE[0]?.id);
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    if (req.method() === 'POST' && path === '/project/reset') {
      tree = [];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ deletedFolders: 1, deletedWorkflows: 1, deletedRuns: 2 }),
      });
      return;
    }
    const body =
      path === '/health'
        ? HEALTH
        : path === '/folders/tree'
          ? tree
          : path === '/nodes'
            ? NODE_CATALOG
            : path.startsWith('/workflows/') && !path.endsWith('/runs')
              ? {
                  ...WORKFLOW_DETAIL,
                  workflow: { ...WORKFLOW_DETAIL.workflow, id: path.slice('/workflows/'.length) },
                }
              : [];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await mockRealtime(page);

  await page.goto(`/workflows/${WORKFLOW_ID}`);
  await page.getByTestId('workspace-more').click();
  await page.getByTestId('workspace-delete-workflow').click();
  await expect(page.getByTestId('confirm-delete-dialog')).toContainText('Ч/б фото');
  await page.getByTestId('confirm-delete-submit').click();
  await expect(page).not.toHaveURL(new RegExp(WORKFLOW_ID));
  expect(calls).toContain(`DELETE /workflows/${WORKFLOW_ID}`);

  // Каскадное удаление папки с вложенными элементами.
  await page.getByTestId('tree-folder-actions').first().click();
  await page.getByTestId('tree-delete-folder').click();
  await expect(page.getByTestId('confirm-delete-dialog')).toContainText('вложенные элементы');
  await page.getByTestId('confirm-delete-submit').click();
  await expect
    .poll(() => calls.includes(`DELETE /folders/${FOLDER_TREE[0]?.id}?cascade=true`))
    .toBe(true);

  // Очистка всего проекта.
  await page.getByTestId('tree-more').click();
  await page.getByTestId('tree-reset-project').click();
  await expect(page.getByTestId('confirm-delete-dialog')).toContainText(
    'Удалить все папки, сценарии и историю запусков',
  );
  await page.getByTestId('confirm-delete-submit').click();
  await expect.poll(() => calls.includes('POST /project/reset')).toBe(true);
  await expect(page.getByTestId('tree-panel')).toContainText('Папок и сценариев пока нет');
});
