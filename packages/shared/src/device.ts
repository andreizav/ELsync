import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema } from './common.js';

export const DeviceCategorySchema = z.enum([
  'SERVER',
  'CONTROL_CONSOLE',
  'EXTERNAL_HDD',
  'MOBILE_PHONE',
  'LAN_ONLY',
  'SPECIALIZED',
]);
export type DeviceCategory = z.infer<typeof DeviceCategorySchema>;

export const DeviceStatusSchema = z.enum(['ONLINE', 'OFFLINE', 'UNKNOWN']);
export const NetworkPolicySchema = z.enum(['LOCAL', 'LAN_ONLY', 'TAILSCALE']);

/** Устройство парка (§3.5). Фаза 1 — только локальный сервер. */
export const DeviceSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  name: z.string().min(1).max(200),
  category: DeviceCategorySchema,
  subtype: z.string().min(1).optional(),
  status: DeviceStatusSchema,
  capabilities: z.array(z.string().min(1)),
  networkPolicy: NetworkPolicySchema,
  lastSeenAt: IsoDateTimeSchema.optional(),
  meta: z.record(z.string(), z.unknown()),
});
export type Device = z.infer<typeof DeviceSchema>;
