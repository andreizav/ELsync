import type { UserInputAllowlistDetails } from '@elsync/shared';

export const ALLOWLIST_CONFIRM_TITLE = 'Подтверждение изменений вне allowlist';
export const ALLOWLIST_BODY_PREFIX = 'Агент затронул файлы вне path-allowlist:\n';

export const ALLOWLIST_CONFIRM_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'confirm', label: 'Подтвердить' },
  { id: 'reject', label: 'Отклонить' },
];

/** Формирует markdown-тело карточки CONFIRM со списком путей вне allowlist. */
export function buildAllowlistConfirmBody(outsidePaths: readonly string[]): string {
  return `${ALLOWLIST_BODY_PREFIX}${outsidePaths.map((p) => `- \`${p}\``).join('\n')}`;
}

/** Извлекает список путей из markdown-тела карточки подтверждения allowlist. */
export function extractAllowlistPathsFromBody(body: string): string[] | null {
  if (!body.startsWith(ALLOWLIST_BODY_PREFIX)) return null;
  const paths: string[] = [];
  for (const line of body.slice(ALLOWLIST_BODY_PREFIX.length).split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('- `') && trimmed.endsWith('`') && trimmed.length > 4) {
      paths.push(trimmed.slice(3, -1));
    }
  }
  return paths.length > 0 ? paths : null;
}

export function buildAllowlistDetailsFromPaths(
  paths: readonly string[],
): UserInputAllowlistDetails {
  const sorted = [...paths].sort();
  return {
    pathsKey: sorted.join(','),
    paths: [...paths],
  };
}
