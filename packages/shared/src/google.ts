import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';
import { SecretMetaSchema } from './settings.js';

export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export const ScopeUpgradeRecordSchema = z.strictObject({
  scope: z.literal('drive.readonly'),
  reason: z.string().trim().min(1).max(500),
  requestedAt: IsoDateTimeSchema,
  approvedByUserId: IdSchema,
  approvedAt: IsoDateTimeSchema,
  grantedAt: IsoDateTimeSchema.optional(),
});
export type ScopeUpgradeRecord = z.infer<typeof ScopeUpgradeRecordSchema>;

export const GoogleAccountViewSchema = z.strictObject({
  id: IdSchema,
  accountId: z.string().regex(/^google:.+@.+$/),
  accountEmail: z.string().email(),
  scopes: z.array(z.string().min(1)),
  hasDriveReadonly: z.boolean(),
  refreshSecret: SecretMetaSchema,
  scopeUpgrades: z.array(ScopeUpgradeRecordSchema),
  createdAt: IsoDateTimeSchema,
});
export type GoogleAccountView = z.infer<typeof GoogleAccountViewSchema>;

export const GoogleAuthUrlQuerySchema = z.strictObject({
  redirectUri: z.string().url().max(2048).optional(),
});
export type GoogleAuthUrlQuery = z.infer<typeof GoogleAuthUrlQuerySchema>;

export const GoogleAuthUrlResponseSchema = z.strictObject({
  authUrl: z.string().url(),
  state: z.string().min(16),
  redirectUri: z.string().url(),
});
export type GoogleAuthUrlResponse = z.infer<typeof GoogleAuthUrlResponseSchema>;

export const GoogleCallbackQuerySchema = z.strictObject({
  code: z.string().min(1),
  state: z.string().min(1),
  redirectUri: z.string().url().max(2048).optional(),
});
export type GoogleCallbackQuery = z.infer<typeof GoogleCallbackQuerySchema>;

export const GoogleScopeUpgradeRequestSchema = z.strictObject({
  scope: z.literal('drive.readonly'),
  reason: z.string().trim().min(1).max(500),
  redirectUri: z.string().url().max(2048).optional(),
});
export type GoogleScopeUpgradeRequest = z.infer<typeof GoogleScopeUpgradeRequestSchema>;

export const GooglePickerConfigQuerySchema = z.strictObject({
  accountId: z.string().min(1).optional(),
});
export type GooglePickerConfigQuery = z.infer<typeof GooglePickerConfigQuerySchema>;

export const GooglePickerConfigResponseSchema = z.strictObject({
  clientId: z.string().min(1),
  appId: z.string().nullable(),
  developerKey: z.string().nullable(),
  oauthToken: z.string().min(1),
  accountEmail: z.string().email(),
});
export type GooglePickerConfigResponse = z.infer<typeof GooglePickerConfigResponseSchema>;
