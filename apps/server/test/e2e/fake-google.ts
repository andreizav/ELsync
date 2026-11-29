import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type {
  DriveApiChange,
  DriveApiFile,
  GoogleDriveTransport,
} from '../../src/integrations/google/google-drive.service.js';
import type { GoogleOAuthTransport } from '../../src/integrations/google/google-oauth.service.js';

/** Аккаунт и папки Сценария 1 (их же использует фейковый CLI, `fake-claude-e2e.mjs`). */
export const E2E_ACCOUNT_EMAIL = 'e2e@example.com';
export const E2E_SOURCE_FOLDER = 'e2e-photos';
export const E2E_TARGET_FOLDER = 'e2e-photos-bw';
export const E2E_PHOTO_COUNT = 100;

interface StoredFile {
  meta: DriveApiFile;
  data: Buffer;
}

/** In-memory Google Drive: папка-источник со 100 цветными JPEG, загрузки — в папку-приёмник. */
export async function createFakeDrive(): Promise<{
  transport: GoogleDriveTransport;
  files: Map<string, StoredFile>;
}> {
  const files = new Map<string, StoredFile>();
  const changes: DriveApiChange[] = [];
  for (let i = 0; i < E2E_PHOTO_COUNT; i++) {
    const data = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 3,
        background: { r: (i * 37) % 256, g: 120, b: 200 },
      },
    })
      .jpeg()
      .toBuffer();
    const id = `photo-${String(i).padStart(3, '0')}`;
    files.set(id, {
      meta: {
        id,
        name: `${id}.jpg`,
        mimeType: 'image/jpeg',
        size: String(data.length),
        parents: [E2E_SOURCE_FOLDER],
      },
      data,
    });
  }

  const transport: GoogleDriveTransport = {
    async listFilesPage({ q, pageToken, pageSize = 100 }) {
      const folder = /'([^']+)' in parents/.exec(q)?.[1];
      const all = [...files.values()]
        .map((f) => f.meta)
        .filter((f) => !f.trashed && (!folder || f.parents?.includes(folder)));
      const start = pageToken ? Number(pageToken) : 0;
      const page = all.slice(start, start + pageSize);
      const next = start + pageSize < all.length ? String(start + pageSize) : undefined;
      return next ? { files: page, nextPageToken: next } : { files: page };
    },
    async downloadFile({ fileId }) {
      const file = files.get(fileId);
      if (!file) throw new Error(`fake drive: нет файла ${fileId}`);
      return file.data;
    },
    async uploadFile({ folderId, name, mimeType, data, appProperties }) {
      const meta: DriveApiFile = {
        id: `up-${randomUUID()}`,
        name,
        mimeType,
        size: String(data.length),
        parents: [folderId],
        appProperties,
      };
      files.set(meta.id, { meta, data });
      changes.push({ fileId: meta.id, file: meta });
      return meta;
    },
    async getStartPageToken() {
      return String(changes.length);
    },
    async listChangesPage({ pageToken }) {
      const start = Number(pageToken) || 0;
      return { changes: changes.slice(start), newStartPageToken: String(changes.length) };
    },
  };
  return { transport, files };
}

/** OAuth без Google: короткоживущий access-токен по любому refresh-токену. */
export const fakeOAuthTransport: GoogleOAuthTransport = {
  async exchangeCode() {
    return {
      accessToken: 'e2e-access',
      refreshToken: 'e2e-refresh',
      expiresInSec: 3600,
      scopes: ['https://www.googleapis.com/auth/drive.file'],
    };
  },
  async refreshAccessToken() {
    return {
      accessToken: 'e2e-access',
      expiresInSec: 3600,
      scopes: ['https://www.googleapis.com/auth/drive.file'],
    };
  },
  async getUserEmail() {
    return E2E_ACCOUNT_EMAIL;
  },
};
