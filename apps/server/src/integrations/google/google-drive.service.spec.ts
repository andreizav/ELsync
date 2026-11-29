import { GOOGLE_DRIVE_FILE_SCOPE } from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import { ElsyncError } from '../../common/elsync-error.js';
import type { RedisService } from '../../redis/redis.service.js';
import { WriteLedgerService } from '../../triggers/write-ledger.service.js';
import {
  GoogleDriveClientService,
  GoogleDriveHttpError,
  type GoogleDriveTransport,
} from './google-drive.service.js';
import type { GoogleOAuthService } from './google-oauth.service.js';

function makeStubOAuth(scopes: string[] = [GOOGLE_DRIVE_FILE_SCOPE]): GoogleOAuthService {
  return {
    async getConnectionAndAccessToken(_tenantId: string, accountId: string) {
      if (
        !scopes.includes(GOOGLE_DRIVE_FILE_SCOPE) &&
        !scopes.some((s) => s.includes('drive.readonly'))
      ) {
        throw new ElsyncError(
          'GOOGLE_DRIVE_SCOPE_INSUFFICIENT',
          'Missing Drive scope',
          { accountId, requiredScope: 'drive.file' },
          { status: 403 },
        );
      }
      return {
        connectionId: 'conn-1',
        accountEmail: 'owner@example.com',
        scopes,
        accessToken: 'ya29.mock',
      };
    },
  } as unknown as GoogleOAuthService;
}

describe('GoogleDriveClientService (T06)', () => {
  it('paginates files.list across pages and ignores folders + own appProperties.elsyncRunId files', async () => {
    const pages: Record<string, Parameters<GoogleDriveTransport['listFilesPage']>[0][]> = {};
    const transport: GoogleDriveTransport = {
      async listFilesPage(params) {
        (pages['calls'] ??= []).push(params);
        if (!params.pageToken) {
          return {
            nextPageToken: 'page-2',
            files: [
              { id: 'dir-1', name: 'Sub', mimeType: 'application/vnd.google-apps.folder' },
              { id: 'f-1', name: 'one.jpg', mimeType: 'image/jpeg', sha256Checksum: 'sha1' },
              {
                id: 'f-own',
                name: 'one_bw.jpg',
                mimeType: 'image/jpeg',
                appProperties: { elsyncRunId: 'run-99' },
              },
            ],
          };
        }
        return {
          files: [{ id: 'f-2', name: 'two.jpg', mimeType: 'image/jpeg', sha256Checksum: 'sha2' }],
        };
      },
      downloadFile: async () => Buffer.from('img'),
      uploadFile: async ({ name }) => ({ id: 'up-1', name, mimeType: 'image/jpeg' }),
      getStartPageToken: async () => 'start-1',
      listChangesPage: async () => ({ changes: [], newStartPageToken: 'start-2' }),
    };

    const ledger = new WriteLedgerService({ getClient: () => null } as unknown as RedisService);
    const client = new GoogleDriveClientService(makeStubOAuth(), ledger, transport);

    const files = await client.listFolderFiles('t1', 'google:owner@example.com', 'fld-1');
    expect(files.map((f) => f.id)).toEqual(['f-1', 'f-2']);
    expect(pages['calls']).toHaveLength(2);
    expect(pages['calls']?.[1]?.pageToken).toBe('page-2');
  });

  it('paginates changes.list keeping final newStartPageToken and ignores own writes', async () => {
    const ledger = new WriteLedgerService({ getClient: () => null } as unknown as RedisService);
    await ledger.expectWrite('t1', 'gdrive:f-ledger', 'sha-ledger');

    const transport: GoogleDriveTransport = {
      listFilesPage: async () => ({ files: [] }),
      downloadFile: async () => Buffer.alloc(0),
      uploadFile: async ({ name }) => ({ id: 'u', name, mimeType: 'image/jpeg' }),
      getStartPageToken: async () => 'tok-0',
      async listChangesPage({ pageToken }) {
        if (pageToken === 'tok-0') {
          return {
            nextPageToken: 'tok-mid',
            changes: [
              {
                fileId: 'f-own',
                file: {
                  id: 'f-own',
                  name: 'own_bw.jpg',
                  mimeType: 'image/jpeg',
                  appProperties: { elsyncRunId: 'run-1' },
                },
              },
              {
                fileId: 'f-ledger',
                file: {
                  id: 'f-ledger',
                  name: 'ledger.jpg',
                  mimeType: 'image/jpeg',
                  sha256Checksum: 'sha-ledger',
                },
              },
              {
                fileId: 'f-ext-1',
                file: {
                  id: 'f-ext-1',
                  name: 'ext1.jpg',
                  mimeType: 'image/jpeg',
                  parents: ['fld-1'],
                },
              },
            ],
          };
        }
        return {
          newStartPageToken: 'tok-final',
          changes: [
            {
              fileId: 'f-ext-2',
              file: { id: 'f-ext-2', name: 'ext2.jpg', mimeType: 'image/jpeg', parents: ['fld-1'] },
            },
          ],
        };
      },
    };

    const client = new GoogleDriveClientService(makeStubOAuth(), ledger, transport);
    const start = await client.getStartPageToken('t1', 'google:owner@example.com');
    expect(start).toBe('tok-0');

    const res = await client.listChanges('t1', 'google:owner@example.com', start);
    expect(res.nextPageToken).toBe('tok-final');
    expect(res.changes.map((c) => c.fileId)).toEqual(['f-ext-1', 'f-ext-2']);
  });

  it('throws typed GOOGLE_DRIVE_SCOPE_INSUFFICIENT on missing scope or Drive 403 insufficientPermissions', async () => {
    const ledger = new WriteLedgerService({ getClient: () => null } as unknown as RedisService);

    // 1) Отсутствует нужный скоуп у аккаунта
    const noScopeClient = new GoogleDriveClientService(makeStubOAuth(['openid', 'email']), ledger);
    await expect(
      noScopeClient.listFolderFiles('t1', 'google:owner@example.com', 'fld-1'),
    ).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_SCOPE_INSUFFICIENT' });

    // 2) Drive API отвечает 403 insufficientPermissions (например, drive.file не видит старую папку)
    const transport403: GoogleDriveTransport = {
      listFilesPage: async () => {
        throw new GoogleDriveHttpError(403, 'insufficientPermissions', 'Insufficient Permission');
      },
      downloadFile: async () => Buffer.alloc(0),
      uploadFile: async ({ name }) => ({ id: 'u', name, mimeType: 'image/jpeg' }),
      getStartPageToken: async () => 't',
      listChangesPage: async () => ({ changes: [], newStartPageToken: 't2' }),
    };
    const driveClient = new GoogleDriveClientService(makeStubOAuth(), ledger, transport403);
    await expect(
      driveClient.listFolderFiles('t1', 'google:owner@example.com', 'fld-1'),
    ).rejects.toMatchObject({
      code: 'GOOGLE_DRIVE_SCOPE_INSUFFICIENT',
    });
  });
});
