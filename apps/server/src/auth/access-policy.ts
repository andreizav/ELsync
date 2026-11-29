import { ActionSchema, type AccessGrantView, type Action, type Role } from '@elsync/shared';
import type { AuthContext } from './auth.types.js';

const ALL_ACTIONS: readonly Action[] = ActionSchema.options;

/** Действия роли по умолчанию (scope `*`) — таблица §8.1. */
export const ROLE_DEFAULT_ACTIONS: Readonly<Record<Role, readonly Action[]>> = {
  OWNER: ALL_ACTIONS,
  ADMIN: ['view', 'run', 'edit', 'approve', 'admin'],
  CONSOLE_RESTRICTED: [],
  CHILD_SOURCE_ONLY: [],
};

/**
 * Потолок роли: grant не может выдать больше. ADMIN никогда не получает `publish`,
 * пульт — `publish`/`admin`, дочернее устройство — ничего, кроме `source_only` (§8.1).
 */
export const ROLE_ACTION_CEILING: Readonly<Record<Role, readonly Action[]>> = {
  OWNER: ALL_ACTIONS,
  ADMIN: ['view', 'run', 'edit', 'approve', 'admin', 'source_only'],
  CONSOLE_RESTRICTED: ['view', 'run', 'edit', 'approve', 'source_only'],
  CHILD_SOURCE_ONLY: ['source_only'],
};

function capped(role: Role, actions: Iterable<Action>): Set<Action> {
  const ceiling = new Set(ROLE_ACTION_CEILING[role]);
  return new Set([...actions].filter((action) => ceiling.has(action)));
}

function sorted(actions: Iterable<Action>): Action[] {
  const set = new Set(actions);
  return ALL_ACTIONS.filter((action) => set.has(action));
}

/** Действия над любым объектом: роль по умолчанию ∪ grant со scope `*`. */
export function globalActions(auth: AuthContext): Action[] {
  const actions = new Set<Action>(ROLE_DEFAULT_ACTIONS[auth.user.role]);
  for (const grant of auth.grants) {
    if (grant.scope === '*') grant.actions.forEach((action) => actions.add(action));
  }
  return sorted(capped(auth.user.role, actions));
}

/**
 * Эффективные действия над объектом запроса: `globalActions` ∪ grant, чей scope совпадает с одним
 * из `scopes` объекта (например, `routine:<id>`; T04 добавит и папку рутины).
 */
export function effectiveActions(auth: AuthContext, scopes: readonly string[]): Set<Action> {
  const actions = new Set<Action>(globalActions(auth));
  const wanted = new Set(scopes);
  for (const grant of auth.grants) {
    if (grant.scope !== '*' && wanted.has(grant.scope)) {
      capped(auth.user.role, grant.actions).forEach((action) => actions.add(action));
    }
  }
  return actions;
}

/** Grant на конкретные объекты (для `GET /me`), уже с потолком роли. */
export function scopedGrants(auth: AuthContext): AccessGrantView[] {
  const byScope = new Map<string, Set<Action>>();
  for (const grant of auth.grants) {
    if (grant.scope === '*') continue;
    const actions = byScope.get(grant.scope) ?? new Set<Action>();
    capped(auth.user.role, grant.actions).forEach((action) => actions.add(action));
    byScope.set(grant.scope, actions);
  }
  return [...byScope]
    .filter(([, actions]) => actions.size > 0)
    .map(([scope, actions]) => ({ scope, actions: sorted(actions) }))
    .sort((a, b) => a.scope.localeCompare(b.scope));
}
