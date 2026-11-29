import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, NamespaceSchema, TenantIdSchema } from './common.js';

export const SourceTypeSchema = z.enum([
  'manual',
  'cron',
  'calendar',
  'file_watch',
  'drive_changes',
  'event',
  'messenger',
  'device',
  /** Прямой вызов элемента: `POST /elements/:key/invoke` (§3.2.1). */
  'api',
  /** Вызов элемента как MCP-инструмента (§3.2.1, §10.3). */
  'mcp',
]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

/** Внешний аккаунт: `google:<email>`, `whatsapp:<jid>` … */
export const AccountIdSchema = z
  .string()
  .max(320)
  .regex(/^[a-z][a-z0-9_-]*:.+$/, 'accountId вида <provider>:<id>');

/**
 * Происхождение данных (§3.1). Обязателен у каждого payload, запуска, алерта и точки Qdrant;
 * `deviceId`/`accountId` — когда применимо.
 */
export const OriginContextSchema = z.strictObject({
  tenantId: TenantIdSchema,
  /** По умолчанию `routine:<routineId>` (см. `routineNamespace`). */
  namespace: NamespaceSchema,
  runId: IdSchema,
  sourceType: SourceTypeSchema,
  triggeredAt: IsoDateTimeSchema,
  /** Устройство-источник (Фаза 1: id локального сервера). */
  deviceId: IdSchema.optional(),
  accountId: AccountIdSchema.optional(),
  /** Кто инициировал (manual). */
  userId: IdSchema.optional(),
});
export type OriginContext = z.infer<typeof OriginContextSchema>;
