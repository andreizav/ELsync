import { z } from 'zod';
import { NamespaceSchema, TenantIdSchema, type TenantId } from './common.js';

/** Единственный tenant V3 (spec §3.1). До миграции V3-05 сервер ещё работает с `local`. */
export const DEFAULT_TENANT_ID = 'owner';
/** Tenant V2; переводится в `owner` командой `tenant:migrate-owner` (spec §8.3). */
export const LEGACY_TENANT_ID = 'local';
/** Namespace по умолчанию внутри tenant. */
export const DEFAULT_NAMESPACE = 'default';

/** Namespace сценария: `workflow:<workflowId>` (дедуп, Qdrant, OriginContext). */
export function workflowNamespace<const Id extends string>(workflowId: Id): `workflow:${Id}` {
  return `workflow:${workflowId}`;
}

/** Область изоляции запроса к PostgreSQL/Qdrant: tenant + namespace. */
export const TenantScopeSchema = z.strictObject({
  tenantId: TenantIdSchema,
  namespace: NamespaceSchema,
});
export type TenantScope = z.infer<typeof TenantScopeSchema>;

/**
 * Объект с обязательным `tenantId` (инвариант 5): репозитории принимают только `TenantScoped<…>`,
 * поэтому запрос без tenant не компилируется. Рантайм-страховка — `assertTenantScoped`.
 */
export type TenantScoped<T extends object = object> = T & {
  readonly tenantId: TenantId;
  readonly namespace?: string;
};

/** Ошибка нарушения области tenant (сервер мапит в `ElsyncError` с тем же кодом). */
export class TenantScopeError extends Error {
  readonly code = 'TENANT_SCOPE_REQUIRED';
}

/** Рантайм-проверка: `tenantId` задан и валиден; иначе `TenantScopeError`. */
export function assertTenantScoped<T extends object>(value: T): asserts value is TenantScoped<T> {
  const tenantId: unknown = (value as { tenantId?: unknown }).tenantId;
  if (!TenantIdSchema.safeParse(tenantId).success) {
    throw new TenantScopeError('запрос без tenantId запрещён (инвариант 5)');
  }
}
