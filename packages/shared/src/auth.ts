import { z } from 'zod';
import { IdSchema, TenantIdSchema } from './common.js';

/** Кто пользователь (≡ Prisma `Role`, §8.1). */
export const RoleSchema = z.enum(['OWNER', 'ADMIN', 'CONSOLE_RESTRICTED', 'CHILD_SOURCE_ONLY']);
export type Role = z.infer<typeof RoleSchema>;

/** Что разрешено над объектом (`AccessGrant.actions`, §8.1). */
export const ActionSchema = z.enum([
  'view',
  'run',
  'edit',
  'approve',
  'publish',
  'admin',
  'source_only',
]);
export type Action = z.infer<typeof ActionSchema>;

/** Объект доступа: `routine:<id>`, `folder:<id>`, `device:<id>` или `*`. */
export const AccessScopeSchema = z
  .string()
  .regex(
    /^(?:\*|(?:routine|folder|device):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/,
    'scope вида routine:<uuid>, folder:<uuid>, device:<uuid> или *',
  );
export type AccessScope = z.infer<typeof AccessScopeSchema>;

export type AccessScopeKind = 'routine' | 'folder' | 'device';

export function accessScope(kind: AccessScopeKind, id: string): AccessScope {
  return `${kind}:${id}`;
}

/** `LOCAL_OWNER` — Фаза 1 (единственный владелец без логина); `GOOGLE_OAUTH` — Фаза 4. */
export const AuthModeSchema = z.enum(['LOCAL_OWNER', 'GOOGLE_OAUTH']);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const AccessGrantViewSchema = z.strictObject({
  scope: AccessScopeSchema,
  actions: z.array(ActionSchema),
});
export type AccessGrantView = z.infer<typeof AccessGrantViewSchema>;

/** `GET /me` (§8.2): текущий пользователь, роль и эффективные действия. */
export const MeResponseSchema = z.strictObject({
  user: z.strictObject({
    id: IdSchema,
    displayName: z.string().min(1),
    email: z.email().nullable(),
    role: RoleSchema,
    isLocalOwner: z.boolean(),
  }),
  tenantId: TenantIdSchema,
  authMode: AuthModeSchema,
  /** Разрешены эндпоинты `admin*` (`@RequireOwner`). */
  isOwner: z.boolean(),
  /** Действия над любым объектом: действия роли по умолчанию ∪ grant со scope `*`. */
  actions: z.array(ActionSchema),
  /** Grant на конкретные объекты (без `*`): действуют только для своего scope. */
  grants: z.array(AccessGrantViewSchema),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;
