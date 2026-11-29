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
export type DeviceStatus = z.infer<typeof DeviceStatusSchema>;

export const NetworkPolicySchema = z.enum(['LOCAL', 'LAN_ONLY', 'TAILSCALE']);
export type NetworkPolicy = z.infer<typeof NetworkPolicySchema>;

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

export const CreateDeviceRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  category: DeviceCategorySchema,
  subtype: z.string().trim().min(1).max(100).optional(),
  status: DeviceStatusSchema.default('UNKNOWN'),
  capabilities: z.array(z.string().min(1)).default([]),
  networkPolicy: NetworkPolicySchema.default('LOCAL'),
  meta: z.record(z.string(), z.unknown()).default({}),
});
export type CreateDeviceRequest = z.infer<typeof CreateDeviceRequestSchema>;

export const UpdateDeviceRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200).optional(),
    category: DeviceCategorySchema.optional(),
    subtype: z.string().trim().min(1).max(100).nullable().optional(),
    status: DeviceStatusSchema.optional(),
    capabilities: z.array(z.string().min(1)).optional(),
    networkPolicy: NetworkPolicySchema.optional(),
    lastSeenAt: IsoDateTimeSchema.nullable().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), {
    message: 'нужно хотя бы одно поле',
  });
export type UpdateDeviceRequest = z.infer<typeof UpdateDeviceRequestSchema>;

export const FsBrowseQuerySchema = z.strictObject({
  deviceId: IdSchema.optional(),
  path: z.string().max(4096).optional(),
});
export type FsBrowseQuery = z.infer<typeof FsBrowseQuerySchema>;

export const FsBrowseEntrySchema = z.strictObject({
  name: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(['directory', 'file']),
  sizeBytes: z.int().nonnegative().optional(),
  modifiedAt: IsoDateTimeSchema.optional(),
});
export type FsBrowseEntry = z.infer<typeof FsBrowseEntrySchema>;

export const FsBrowseResponseSchema = z.strictObject({
  deviceId: IdSchema,
  currentPath: z.string().min(1),
  parentPath: z.string().nullable(),
  roots: z.array(z.string().min(1)),
  entries: z.array(FsBrowseEntrySchema),
});
export type FsBrowseResponse = z.infer<typeof FsBrowseResponseSchema>;
