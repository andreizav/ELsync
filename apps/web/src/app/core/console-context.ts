import type { ConsoleContext, ConsoleSettingsSection } from '@elsync/shared';
import { CONSOLE_SETTINGS_SECTIONS, PROJECT_CONSOLE_CONTEXT } from '@elsync/shared/console-core';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Навигация → контекст пульта (V3-11a): чистая функция URL → `ConsoleContext`.
 * Невалидные id (ручной ввод URL) дают PROJECT — тело сообщения чата всегда проходит Zod.
 */
export function consoleContextFromUrl(url: string): ConsoleContext {
  const parsed = new URL(url, 'http://local');
  const parts = parsed.pathname.split('/').filter(Boolean);
  const [head, id] = parts;

  switch (head) {
    case undefined:
      return PROJECT_CONSOLE_CONTEXT;
    case 'workflows':
    case 'routines':
      return id && UUID_RE.test(id)
        ? { surface: 'workflow', scopeType: 'WORKFLOW', workflowId: id }
        : { surface: 'workflows', scopeType: 'PROJECT' };
    case 'alerts':
    case 'devices':
    case 'archive':
      return { surface: head, scopeType: 'PROJECT' };
    case 'settings': {
      const tab = parsed.searchParams.get('tab');
      const section = CONSOLE_SETTINGS_SECTIONS.find((s): s is ConsoleSettingsSection => s === tab);
      return { surface: 'settings', scopeType: 'PROJECT', section: section ?? 'providers' };
    }
    case 'jobs':
      return id && UUID_RE.test(id)
        ? { surface: 'job', scopeType: 'PROJECT', entityId: id }
        : PROJECT_CONSOLE_CONTEXT;
    default:
      return PROJECT_CONSOLE_CONTEXT;
  }
}

/** Фокус узла на холсте сужает контекст сценария до `NODE` (снятие выбора — обратно). */
export function withNodeFocus(workflowId: string, nodeId: string | null): ConsoleContext {
  if (!nodeId) return { surface: 'workflow', scopeType: 'WORKFLOW', workflowId };
  return { surface: 'node', scopeType: 'NODE', workflowId, nodeId: nodeId.slice(0, 128) };
}
