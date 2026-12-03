import { expect, test, type Page } from '@playwright/test';
import { MOCK_ALERTS, MOCK_USER_INPUT } from '../src/app/testing/mock-fixtures';

/** V3-11: открытый алерт и запрос агента — интерактивными карточками на пульте `/`. */

const ALERT = MOCK_ALERTS[0];
const HEALTH = {
  status: 'ok',
  version: '0.1.0',
  gitCommit: null,
  publishing: false,
  components: { db: { status: 'ok' } },
};

interface ApiLog {
  actions: unknown[];
  answers: unknown[];
}

async function mockBackend(page: Page): Promise<ApiLog> {
  const log: ApiLog = { actions: [], answers: [] };
  let alert = { ...ALERT };
  let request = { ...MOCK_USER_INPUT };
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
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const reply = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/health') return reply(HEALTH);
    if (path === '/alerts') {
      const status = url.searchParams.get('status');
      return reply(!status || alert.status === status ? [alert] : []);
    }
    if (path === `/alerts/${ALERT?.id}/actions` && req.method() === 'POST') {
      log.actions.push(req.postDataJSON());
      alert = {
        ...alert,
        status: 'RESOLVED',
        resolution: { action: 'retry', resolvedBy: 'user_button' },
      } as typeof alert;
      return reply(alert);
    }
    if (path === '/user-input-requests') {
      const status = url.searchParams.get('status');
      return reply(!status || request.status === status ? [request] : []);
    }
    if (path === `/user-input-requests/${MOCK_USER_INPUT.id}/answer` && req.method() === 'POST') {
      log.answers.push(req.postDataJSON());
      request = { ...request, status: 'ANSWERED' };
      return reply(request);
    }
    return reply(req.method() === 'GET' ? [] : {});
  });
  return log;
}

test('открытый алерт — карточка на пульте; «Повторить» из чата → RESOLVED, бейдж алертов гаснет', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const log = await mockBackend(page);
  await page.goto('/');
  const attention = page.getByTestId('console-attention');
  const card = attention.getByTestId('alert-card');
  await expect(card).toContainText(ALERT?.title ?? '');
  await expect(card.getByTestId('alert-card-status')).toHaveText('Открыт');
  await expect(page.getByTestId('alerts-indicator')).toContainText('1');

  await card.getByTestId('alert-card-action-retry').click();
  await expect(card.getByTestId('alert-card-status')).toHaveText('Решён');
  await expect(card).toHaveAttribute('data-status', 'RESOLVED');
  expect(log.actions).toEqual([{ action: 'retry' }]);
  await expect(page.getByTestId('alerts-indicator')).toContainText('0');
  expect(errors).toEqual([]);
});

test('запрос агента CHOICE отвечается прямо из ленты пульта (без сессии задачи)', async ({
  page,
}) => {
  const log = await mockBackend(page);
  await page.goto('/');
  const card = page.getByTestId('console-attention').getByTestId('user-input-card');
  await expect(card).toHaveAttribute('data-input-kind', 'CHOICE');
  await card.getByLabel('Фото / ЧБ').check();
  await card.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByTestId('input-request-answered')).toBeVisible();
  expect(log.answers).toEqual([{ requestId: MOCK_USER_INPUT.id, choiceIds: ['bw'] }]);
});
