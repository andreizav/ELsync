import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  GOOGLE_DRIVE_READONLY_SCOPE,
  GoogleAccountViewSchema,
  GoogleAuthUrlResponseSchema,
  GooglePickerConfigResponseSchema,
  GoogleScopeUpgradeRequestSchema,
} from './google.js';

describe('google contracts', () => {
  it('validates GoogleAccountViewSchema', () => {
    const now = new Date().toISOString();
    const parsed = GoogleAccountViewSchema.parse({
      id: randomUUID(),
      accountId: 'google:owner@example.com',
      accountEmail: 'owner@example.com',
      scopes: ['openid', 'email', GOOGLE_DRIVE_FILE_SCOPE],
      hasDriveReadonly: false,
      refreshSecret: {
        secretId: randomUUID(),
        label: 'oauth:google:owner@example.com',
        last4: '1234',
        masked: '••••1234',
        updatedAt: now,
      },
      scopeUpgrades: [
        {
          scope: 'drive.readonly',
          reason: 'Read existing photos',
          requestedAt: now,
          approvedByUserId: randomUUID(),
          approvedAt: now,
        },
      ],
      createdAt: now,
    });
    expect(parsed.accountId).toBe('google:owner@example.com');
  });

  it('validates auth-url, scope-upgrade and picker-config schemas', () => {
    expect(
      GoogleAuthUrlResponseSchema.parse({
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc',
        state: '0123456789abcdef',
        redirectUri: 'http://localhost:8080/api/v1/integrations/google/callback',
      }).state,
    ).toHaveLength(16);

    expect(
      GoogleScopeUpgradeRequestSchema.parse({
        scope: 'drive.readonly',
        reason: 'drive.file did not show pre-existing photos in Picker folder',
      }).scope,
    ).toBe('drive.readonly');

    expect(
      GooglePickerConfigResponseSchema.parse({
        clientId: '123-abc.apps.googleusercontent.com',
        appId: '123456789',
        developerKey: null,
        oauthToken: 'ya29.test',
        accountEmail: 'owner@example.com',
      }).oauthToken,
    ).toBe('ya29.test');

    expect(GOOGLE_DRIVE_READONLY_SCOPE).toContain('drive.readonly');
  });
});
