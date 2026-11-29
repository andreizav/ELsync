import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ElsyncError } from '../../common/elsync-error.js';
import { sha256Hex } from '../../triggers/dedup.service.js';
import type { DriveChangeItem, DriveChangesClient } from '../../triggers/triggers.service.js';
import { WriteLedgerService } from '../../triggers/write-ledger.service.js';
import { GoogleOAuthService } from './google-oauth.service.js';

export const GOOGLE_DRIVE_TRANSPORT = Symbol('GOOGLE_DRIVE_TRANSPORT');

export interface DriveApiFile {
  id: string;
  name: string;
  mimeType: string;
  sha256Checksum?: string;
  size?: string;
  parents?: string[];
  trashed?: boolean;
  appProperties?: Record<string, string>;
}

export interface DriveApiChange {
  fileId: string;
  removed?: boolean;
  file?: DriveApiFile;
}

export interface GoogleDriveTransport {
  listFilesPage(params: {
    accessToken: string;
    q: string;
    pageToken?: string;
    pageSize?: number;
  }): Promise<{ files: DriveApiFile[]; nextPageToken?: string }>;
  downloadFile(params: { accessToken: string; fileId: string }): Promise<Buffer>;
  uploadFile(params: {
    accessToken: string;
    folderId: string;
    name: string;
    mimeType: string;
    data: Buffer;
    appProperties: Record<string, string>;
  }): Promise<DriveApiFile>;
  getStartPageToken(params: { accessToken: string }): Promise<string>;
  listChangesPage(params: {
    accessToken: string;
    pageToken: string;
    pageSize?: number;
  }): Promise<{ changes: DriveApiChange[]; nextPageToken?: string; newStartPageToken?: string }>;
}

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';

export class GoogleDriveHttpError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

async function parseDriveError(res: Response): Promise<GoogleDriveHttpError> {
  const text = await res.text();
  let reason: string | undefined;
  try {
    const parsed = JSON.parse(text) as { error?: { errors?: Array<{ reason?: string }> } };
    reason = parsed.error?.errors?.[0]?.reason;
  } catch {
    reason = undefined;
  }
  return new GoogleDriveHttpError(res.status, reason, text.slice(0, 500));
}

export function createFetchGoogleDriveTransport(): GoogleDriveTransport {
  return {
    async listFilesPage({ accessToken, q, pageToken, pageSize = 100 }) {
      const url = new URL(`${DRIVE_API_BASE}/files`);
      url.searchParams.set('q', q);
      url.searchParams.set('pageSize', String(pageSize));
      url.searchParams.set(
        'fields',
        'nextPageToken,files(id,name,mimeType,sha256Checksum,size,parents,trashed,appProperties)',
      );
      url.searchParams.set('includeItemsFromAllDrives', 'true');
      url.searchParams.set('supportsAllDrives', 'true');
      if (pageToken) url.searchParams.set('pageToken', pageToken);

      const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw await parseDriveError(res);
      return (await res.json()) as { files: DriveApiFile[]; nextPageToken?: string };
    },

    async downloadFile({ accessToken, fileId }) {
      const url = new URL(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`);
      url.searchParams.set('alt', 'media');
      url.searchParams.set('supportsAllDrives', 'true');
      const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw await parseDriveError(res);
      return Buffer.from(await res.arrayBuffer());
    },

    async uploadFile({ accessToken, folderId, name, mimeType, data, appProperties }) {
      const boundary = `elsync_${randomUUID()}`;
      const metadata = JSON.stringify({ name, parents: [folderId], appProperties });
      const head = Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
          `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        'utf8',
      );
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
      const body = Buffer.concat([head, data, tail]);

      const url = new URL(`${DRIVE_UPLOAD_BASE}/files`);
      url.searchParams.set('uploadType', 'multipart');
      url.searchParams.set('supportsAllDrives', 'true');
      url.searchParams.set(
        'fields',
        'id,name,mimeType,sha256Checksum,size,parents,trashed,appProperties',
      );

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': `multipart/related; boundary=${boundary}`,
        },
        body,
      });
      if (!res.ok) throw await parseDriveError(res);
      return (await res.json()) as DriveApiFile;
    },

    async getStartPageToken({ accessToken }) {
      const url = new URL(`${DRIVE_API_BASE}/changes/startPageToken`);
      url.searchParams.set('supportsAllDrives', 'true');
      const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw await parseDriveError(res);
      const json = (await res.json()) as { startPageToken: string };
      return json.startPageToken;
    },

    async listChangesPage({ accessToken, pageToken, pageSize = 100 }) {
      const url = new URL(`${DRIVE_API_BASE}/changes`);
      url.searchParams.set('pageToken', pageToken);
      url.searchParams.set('pageSize', String(pageSize));
      url.searchParams.set('includeItemsFromAllDrives', 'true');
      url.searchParams.set('supportsAllDrives', 'true');
      url.searchParams.set(
        'fields',
        'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,sha256Checksum,parents,trashed,appProperties))',
      );
      const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw await parseDriveError(res);
      return (await res.json()) as {
        changes: DriveApiChange[];
        nextPageToken?: string;
        newStartPageToken?: string;
      };
    },
  };
}

/**
 * Клиент Google Drive API v3 (§13.5, T06):
 * - проверяет скоуп аккаунта до вызова и мапит 403 недостатка прав в `GOOGLE_DRIVE_SCOPE_INSUFFICIENT`;
 * - поддерживает пагинацию `files.list` и `changes.list`;
 * - игнорирует собственные файлы (`appProperties.elsyncRunId` + `WriteLedgerService`).
 */
@Injectable()
export class GoogleDriveClientService implements DriveChangesClient {
  private readonly transport: GoogleDriveTransport;

  constructor(
    private readonly oauth: GoogleOAuthService,
    private readonly writeLedger: WriteLedgerService,
    @Optional() @Inject(GOOGLE_DRIVE_TRANSPORT) transport?: GoogleDriveTransport | null,
  ) {
    this.transport = transport ?? createFetchGoogleDriveTransport();
  }

  async listFolderFiles(
    tenantId: string,
    accountId: string,
    folderId: string,
  ): Promise<DriveApiFile[]> {
    const auth = await this.oauth.getConnectionAndAccessToken(tenantId, accountId);
    const q = `'${folderId.replaceAll("'", "\\'")}' in parents and trashed = false`;
    const all: DriveApiFile[] = [];
    let pageToken: string | undefined;

    try {
      do {
        const page = await this.transport.listFilesPage({
          accessToken: auth.accessToken,
          q,
          ...(pageToken !== undefined && { pageToken }),
        });
        for (const f of page.files) {
          if (f.trashed || f.mimeType === DRIVE_FOLDER_MIME) continue;
          if (f.appProperties?.['elsyncRunId']) continue;
          all.push(f);
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
    } catch (error) {
      throw this.mapDriveError(error, auth.accountEmail, auth.scopes);
    }

    return all;
  }

  async downloadFile(
    tenantId: string,
    accountId: string,
    fileId: string,
  ): Promise<{ buffer: Buffer; sha256: string }> {
    const auth = await this.oauth.getConnectionAndAccessToken(tenantId, accountId);
    try {
      const buffer = await this.transport.downloadFile({
        accessToken: auth.accessToken,
        fileId,
      });
      return { buffer, sha256: sha256Hex(buffer) };
    } catch (error) {
      throw this.mapDriveError(error, auth.accountEmail, auth.scopes);
    }
  }

  async uploadFile(
    tenantId: string,
    accountId: string,
    params: {
      folderId: string;
      name: string;
      mimeType: string;
      data: Buffer;
      runId: string;
      sha256: string;
    },
  ): Promise<DriveApiFile> {
    const auth = await this.oauth.getConnectionAndAccessToken(tenantId, accountId);
    try {
      return await this.transport.uploadFile({
        accessToken: auth.accessToken,
        folderId: params.folderId,
        name: params.name,
        mimeType: params.mimeType,
        data: params.data,
        appProperties: {
          elsyncRunId: params.runId,
          elsyncSha256: params.sha256,
        },
      });
    } catch (error) {
      throw this.mapDriveError(error, auth.accountEmail, auth.scopes);
    }
  }

  async getStartPageToken(tenantId: string, accountId: string): Promise<string> {
    const auth = await this.oauth.getConnectionAndAccessToken(tenantId, accountId);
    try {
      return await this.transport.getStartPageToken({ accessToken: auth.accessToken });
    } catch (error) {
      throw this.mapDriveError(error, auth.accountEmail, auth.scopes);
    }
  }

  async listChanges(
    tenantId: string,
    accountId: string,
    pageToken: string,
  ): Promise<{ nextPageToken: string; changes: DriveChangeItem[] }> {
    const auth = await this.oauth.getConnectionAndAccessToken(tenantId, accountId);
    const items: DriveChangeItem[] = [];
    let currentToken = pageToken;

    try {
      while (true) {
        const page = await this.transport.listChangesPage({
          accessToken: auth.accessToken,
          pageToken: currentToken,
        });
        for (const ch of page.changes) {
          if (ch.removed || !ch.file || ch.file.trashed) continue;
          if (ch.file.mimeType === DRIVE_FOLDER_MIME) continue;
          if (ch.file.appProperties?.['elsyncRunId']) continue;
          if (
            ch.file.sha256Checksum &&
            (await this.writeLedger.consumeIfExpected(
              tenantId,
              `gdrive:${ch.file.id}`,
              ch.file.sha256Checksum,
            ))
          ) {
            continue;
          }
          items.push({
            fileId: ch.file.id,
            name: ch.file.name,
            ...(ch.file.sha256Checksum !== undefined && { sha256: ch.file.sha256Checksum }),
            ...(ch.file.parents !== undefined && { parents: ch.file.parents }),
            ...(ch.file.appProperties !== undefined && { appProperties: ch.file.appProperties }),
          });
        }

        if (page.nextPageToken) {
          currentToken = page.nextPageToken;
          continue;
        }
        return { nextPageToken: page.newStartPageToken ?? currentToken, changes: items };
      }
    } catch (error) {
      throw this.mapDriveError(error, auth.accountEmail, auth.scopes);
    }
  }

  private mapDriveError(error: unknown, accountEmail: string, scopes: readonly string[]): unknown {
    if (error instanceof ElsyncError) return error;
    if (error instanceof GoogleDriveHttpError) {
      if (
        error.status === 403 &&
        (error.reason === 'insufficientPermissions' ||
          error.reason === 'insufficientFilePermissions' ||
          error.reason === 'forbidden')
      ) {
        return new ElsyncError(
          'GOOGLE_DRIVE_SCOPE_INSUFFICIENT',
          `Недостаточно прав Google Drive для аккаунта ${accountEmail}; требуется дозапрос drive.readonly`,
          {
            accountId: `google:${accountEmail}`,
            requiredScope: 'drive.readonly',
            currentScopes: [...scopes],
            reason: error.reason,
          },
          { status: 403 },
        );
      }
      return new ElsyncError(
        'GOOGLE_DRIVE_API_ERROR',
        `Ошибка Google Drive API (HTTP ${error.status})`,
        { status: error.status, reason: error.reason, message: error.message },
        { status: error.status >= 400 && error.status < 500 ? error.status : 502 },
      );
    }
    return error;
  }
}
