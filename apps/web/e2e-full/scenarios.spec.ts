import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { E2E_STATE_FILE } from '../playwright.full.config';

/**
 * Полный e2e T10 (§16): настоящий сервер, фейковый Claude CLI (`fake-claude-e2e.mjs`), фейковый
 * Google Drive со 100 фото, превью-инстанс отдельным процессом. Тесты идут по порядку.
 */
test.describe.configure({ mode: 'serial' });

interface E2eState {
  repoDir: string;
  worktreesDir: string;
  apiUrl: string;
}

const state = (): E2eState => JSON.parse(readFileSync(E2E_STATE_FILE, 'utf8')) as E2eState;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /FF\d{4}/.test(message.text())) errors.push(message.text());
  });
  return errors;
}

test('Сценарий 1: промпт → DEMO-граф → прогон 100/100 → триггер из чата узла → Done → публикация', async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  await page.goto('/workflows');

  // Этап 1: мастер.
  await page.getByTestId('create-workflow-btn').click();
  await page.getByTestId('wizard-next').click();
  await page.getByTestId('wizard-name').fill('Ч/б фото');
  await page
    .getByTestId('wizard-prompt')
    .fill('Бери фото из папки Google Drive и сохраняй ч/б копии в соседнюю папку');
  await page.getByTestId('wizard-build').click();

  // Экран сборки: граф появляется на холсте, затем Этап 2 (DEMO).
  await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]{36}$/);
  const workflowId = page.url().split('/').at(-1) ?? '';
  const nodes = page.locator('[data-node-id]');
  await expect(nodes).toHaveCount(3, { timeout: 90_000 });
  await expect(page.locator('[data-node-status="DEMO"]')).toHaveCount(3);
  const panel = page.getByTestId('workflow-job-panel');
  await expect(panel.getByTestId('job-status')).toHaveText('Готово к проверке', {
    timeout: 90_000,
  });
  await expect(page.getByTestId('workspace-workflow-status')).toHaveText('DEMO');

  // Пробный прогон в превью: 100 / 100.
  await page.getByRole('button', { name: /Пробный прогон/ }).click();
  const progress = page.getByTestId('run-progress-bar');
  await expect(progress).toContainText('100 / 100', { timeout: 120_000 });
  await expect(progress).toContainText('Успешно');

  // Чат действия: «запускай при добавлении нового фото» → drive_changes триггер на TRIGGER-узле.
  const actionNode = page.locator('[data-node-id]').filter({ hasText: /image\.grayscale/ });
  await actionNode.click();
  await panel.getByTestId('job-message-input').fill('запускай при добавлении нового фото');
  await panel.getByTestId('job-message-send').click();
  await expect(panel.getByTestId('job-feed')).toContainText('Добавлен триггер DRIVE_CHANGES', {
    timeout: 90_000,
  });
  await expect(panel.getByTestId('job-status')).toHaveText('Готово к проверке', {
    timeout: 90_000,
  });
  const detail = (await (await page.request.get(`/api/v1/workflows/${workflowId}`)).json()) as {
    draftVersion: { graph: { nodes: { activation?: { mode: string } }[] } };
  };
  expect(detail.draftVersion.graph.nodes.map((n) => n.activation?.mode).filter(Boolean)).toEqual([
    'poll',
  ]);

  // Done по всем узлам DEMO.
  const nodeIds = await nodes.evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-node-id') ?? ''),
  );
  for (const nodeId of nodeIds) {
    const node = page.locator(`[data-node-id="${nodeId}"]`);
    const label = (await node.locator('.truncate').first().textContent())?.trim() ?? '';
    await node.click();
    await expect(panel).toContainText(`Чат узла «${label}»`);
    const done = panel.getByTestId('node-done');
    if (await done.isVisible()) await done.click();
    await expect(panel.getByTestId('node-approved')).toBeVisible();
  }
  await expect(panel).toContainText('Done по узлам: 3 / 3');

  // Гейты → «Опубликовать» → стадии публикации → PUBLISHED.
  await panel.getByTestId('run-gates').click();
  await expect(panel.getByTestId('gates-result')).toContainText('✓ allowlist');
  await expect(panel.getByTestId('publish-job')).toBeEnabled();
  await panel.getByTestId('publish-job').click();
  await expect(page.getByTestId('workspace-workflow-status')).toHaveText('Опубликовано', {
    timeout: 120_000,
  });
  await expect(page.getByTestId('workflow-job-panel')).toHaveCount(0);

  // Ветка и worktree удалены, SKILL.md рутины в main.
  const { repoDir, worktreesDir } = state();
  expect(git(repoDir, 'branch', '--format=%(refname:short)')).toBe('main');
  expect(git(repoDir, 'worktree', 'list').split('\n')).toHaveLength(1);
  expect(existsSync(worktreesDir) ? readdirSync(worktreesDir) : []).toEqual([]);
  const skills = path.join(repoDir, '.claude', 'skills', 'workflows');
  const [skillDir] = readdirSync(skills);
  expect(readFileSync(path.join(skills, skillDir ?? '', 'SKILL.md'), 'utf8')).toContain(
    'PUBLISHED',
  );
  expect(git(repoDir, 'log', '--oneline', '-1')).toContain('chore(skills)');

  expect(errors).toEqual([]);
});

test('Сценарий 4: «Добавь поля для ключей Telegram-бота» → INSTRUCTIONS → SECRET → поле в «Дополнительных»', async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const token = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  await page.goto('/settings');
  // V3-11a: «Добавить настройку» — экран раздела в пульте-«телефоне».
  await page.getByTestId('settings-open-in-phone').click();
  await page.getByTestId('add-setting-prompt').fill('Добавь поля для ключей Telegram-бота');
  await page.getByTestId('add-setting-submit').click();
  await expect(page).toHaveURL(/\/jobs\/[0-9a-f-]{36}$/);

  const instructions = page.locator('[data-input-kind="INSTRUCTIONS"]');
  await expect(instructions).toContainText('@BotFather', { timeout: 90_000 });
  await instructions.getByTestId('instructions-done').click();

  const secretCard = page.locator('[data-input-kind="SECRET"]');
  await expect(secretCard).toBeVisible({ timeout: 60_000 });
  await expect(secretCard.getByTestId('secret-input')).toHaveAttribute('type', 'password');
  await secretCard.getByTestId('secret-input').fill(token);
  await secretCard.getByTestId('secret-submit').click();
  await expect(secretCard).toHaveCount(0);

  await expect(page.getByTestId('job-status')).toHaveText('Готово к проверке', { timeout: 90_000 });
  await page.getByTestId('run-gates').click();
  await expect(page.getByTestId('publish-job')).toBeEnabled();
  await page.getByTestId('publish-job').click();
  await expect(page.getByTestId('job-status')).toHaveText('Опубликована', { timeout: 90_000 });

  await page.getByRole('link', { name: 'Открыть «Дополнительные»' }).click();
  const row = page.locator('[data-setting-key="telegram.botToken"]');
  await expect(row).toContainText('Токен Telegram-бота');
  await expect(row.getByTestId('setting-masked')).toHaveText('••••Dsaw');
  await expect(page.locator('body')).not.toContainText(token);
  expect(errors).toEqual([]);
});

test('Чат: draftPrompt → мастер рутины с тем же текстом и папкой, «Создать элемент» — с видом из черновика', async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  await page.goto('/chat');
  const input = page.locator('textarea').last();

  await input.fill('Подготовь промпт для рутины ч/б фото');
  await page.getByRole('button', { name: 'Отправить' }).last().click();
  const workflowCard = page.getByTestId('draft-prompt-card').last();
  await expect(workflowCard).toContainText('Ч/б копии фото', { timeout: 60_000 });
  await workflowCard.getByTestId('draft-prompt-test-workflow').click();
  await expect(page.getByTestId('wizard-prompt')).toHaveValue(
    'Бери новые фото из папки Drive и сохраняй ч/б копии в соседнюю папку',
  );
  await expect(page.getByTestId('wizard-name')).toHaveValue('Ч/б копии фото');
  await page.getByRole('button', { name: 'Назад' }).click();
  await expect(page.getByTestId('wizard-folder')).toHaveValue(
    '00000000-0000-4000-8000-000000000003',
  );
  await page.keyboard.press('Escape');

  await input.fill('Подготовь промпт для нового элемента Telegram');
  await page.getByRole('button', { name: 'Отправить' }).last().click();
  const nodeCard = page.getByTestId('draft-prompt-card').filter({ hasText: 'Источник Telegram' });
  await expect(nodeCard).toBeVisible({ timeout: 60_000 });
  await nodeCard.getByTestId('draft-prompt-create-node').click();
  await expect(page.getByTestId('node-kind')).toHaveValue('TRIGGER');
  await expect(page.getByTestId('node-prompt')).toHaveValue(
    'Создай источник сообщений Telegram-бота',
  );
  expect(errors).toEqual([]);
});
