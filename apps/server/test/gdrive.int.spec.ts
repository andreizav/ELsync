import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ErrorResponseSchema,
  GOOGLE_DRIVE_FILE_SCOPE,
  GOOGLE_DRIVE_READONLY_SCOPE,
  GoogleAccountViewSchema,
  GoogleAuthUrlResponseSchema,
  GooglePickerConfigResponseSchema,
  RoutineDetailSchema,
  RunViewSchema,
  type Role,
} from '@elsync/shared';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import {
  AUTH_IDENTITY_RESOLVER,
  type AuthIdentityResolver,
} from '../src/auth/identity-resolver.js';
import {
  INBOX_FOLDER_ID,
  LOCAL_OWNER_USER_ID,
  LOCAL_TENANT_ID,
} from '../src/database/seed-database.js';
import { PrismaService } from '../src/database/prisma.service.js';
import {
  GOOGLE_DRIVE_TRANSPORT,
  GoogleDriveClientService,
  type DriveApiFile,
  type GoogleDriveTransport,
} from '../src/integrations/google/google-drive.service.js';
import {
  GOOGLE_OAUTH_TRANSPORT,
  type GoogleOAuthTransport,
} from '../src/integrations/google/google-oauth.service.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';
import { sha256Hex } from '../src/triggers/dedup.service.js';

describe('Google Drive OAuth, scope-upgrade и Сценарий 1 ч/б (T06)', () => {
  let app: INestApplication;
  let baseApi: string;
  let prisma: PrismaService;
  let routines: WorkflowsService;
  let driveClient: GoogleDriveClientService;
  let artifactsRoot: string;

  let actingRole: Role = 'OWNER';
  let actingUserId = LOCAL_OWNER_USER_ID;

  // Управляемые моки OAuth и Drive v3
  let nextExchangeScopes = ['openid', 'email', GOOGLE_DRIVE_FILE_SCOPE];
  let driveFilesByFolder = new Map<string, DriveApiFile[]>();
  let driveFileContents = new Map<string, Buffer>();
  let uploadedDriveFiles: Array<DriveApiFile & { buffer: Buffer }> = [];

  const mockOAuthTransport: GoogleOAuthTransport = {
    async exchangeCode({ code }) {
      return {
        accessToken: `ya29.access-${code}`,
        refreshToken: `1//refresh-secret-${randomBytes(8).toString('hex')}`,
        expiresInSec: 3600,
        scopes: nextExchangeScopes,
      };
    },
    async refreshAccessToken({ refreshToken }) {
      return {
        accessToken: `ya29.refreshed-${refreshToken.reveal().slice(-6)}`,
        expiresInSec: 3600,
        scopes: nextExchangeScopes,
      };
    },
    async getUserEmail() {
      return 'owner@example.com';
    },
  };

  const mockDriveTransport: GoogleDriveTransport = {
    async listFilesPage({ q, pageToken }) {
      const folderMatch = /'([^']+)' in parents/.exec(q);
      const folderId = folderMatch?.[1] ?? 'unknown';
      const all = driveFilesByFolder.get(folderId) ?? [];
      if (all.length > 2 && !pageToken) {
        return { files: all.slice(0, 2), nextPageToken: 'p2' };
      }
      if (pageToken === 'p2') {
        return { files: all.slice(2) };
      }
      return { files: all };
    },
    async downloadFile({ fileId }) {
      const buf = driveFileContents.get(fileId);
      if (!buf) throw new Error(`Mock Drive missing fileId ${fileId}`);
      return buf;
    },
    async uploadFile({ folderId, name, mimeType, data, appProperties }) {
      const file: DriveApiFile = {
        id: `up-${randomUUID().slice(0, 8)}`,
        name,
        mimeType,
        parents: [folderId],
        sha256Checksum: sha256Hex(data),
        appProperties,
      };
      const existing = driveFilesByFolder.get(folderId) ?? [];
      existing.push(file);
      driveFilesByFolder.set(folderId, existing);
      driveFileContents.set(file.id, data);
      uploadedDriveFiles.push({ ...file, buffer: data });
      return file;
    },
    async getStartPageToken() {
      return 'start-token-1';
    },
    async listChangesPage() {
      return { changes: [], newStartPageToken: 'start-token-2' };
    },
  };

  const testIdentityResolver: AuthIdentityResolver = {
    async resolve() {
      return {
        mode: 'LOCAL_OWNER',
        user: {
          id: actingUserId,
          tenantId: LOCAL_TENANT_ID,
          role: actingRole,
          displayName: `Test ${actingRole}`,
          email: null,
          isLocalOwner: actingRole === 'OWNER',
        },
        grants: [],
      };
    },
  };

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) {
      throw new Error('redisUrl не задан для интеграционных тестов T06');
    }
    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-t06-'));
    artifactsRoot = await realpath(rawTmp);

    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_t06_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_ARTIFACTS_DIR', artifactsRoot);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MemoryService)
      .useValue({ health: () => Promise.resolve({ status: 'ok' }) })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .overrideProvider(AUTH_IDENTITY_RESOLVER)
      .useValue(testIdentityResolver)
      .overrideProvider(GOOGLE_OAUTH_TRANSPORT)
      .useValue(mockOAuthTransport)
      .overrideProvider(GOOGLE_DRIVE_TRANSPORT)
      .useValue(mockDriveTransport)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseApi = `${await app.getUrl()}/api/v1`;

    prisma = app.get(PrismaService);
    routines = app.get(WorkflowsService);
    driveClient = app.get(GoogleDriveClientService);

    await api('PUT', '/settings/values/google.oauth.clientId', {
      value: 'test-client-id.apps.googleusercontent.com',
    });
    await api('PUT', '/settings/values/google.oauth.clientSecret', {
      value: 'GOCSPX-test-secret-value-1234',
    });
    await api('PUT', '/settings/values/google.picker.appId', { value: '9876543210' });
    await api('PUT', '/settings/values/google.picker.developerKey', {
      value: 'AIzaTestPickerKey123',
    });
  });

  afterAll(async () => {
    try {
      await prisma?.workflowRun.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.dedupEntry.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.nodeInstance.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.triggerState.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.workflow.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.oAuthConnection.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
      if (artifactsRoot) await rm(artifactsRoot, { recursive: true, force: true });
    }
  });

  async function api(method: string, route: string, body?: unknown) {
    const res = await fetch(`${baseApi}${route}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : null };
  }

  async function waitUntil(pred: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await pred()) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Таймаут ожидания (${timeoutMs} мс)`);
  }

  it('OAuth loopback (PKCE + state → Secret + picker-config) и запрет LAN-IP redirectUri', async () => {
    const badRedirect = await api(
      'GET',
      `/integrations/google/auth-url?redirectUri=${encodeURIComponent('http://192.168.1.50:8080/api/v1/integrations/google/callback')}`,
    );
    expect(badRedirect.status).toBe(400);
    expect(ErrorResponseSchema.parse(badRedirect.json).error.code).toBe(
      'GOOGLE_REDIRECT_URI_INVALID',
    );

    const authUrlRes = await api('GET', '/integrations/google/auth-url');
    expect(authUrlRes.status).toBe(200);
    const { authUrl, state } = GoogleAuthUrlResponseSchema.parse(authUrlRes.json);
    const parsed = new URL(authUrl);
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('scope')).toContain(GOOGLE_DRIVE_FILE_SCOPE);

    const callbackRes = await api(
      'GET',
      `/integrations/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
    );
    expect(callbackRes.status).toBe(200);
    const account = GoogleAccountViewSchema.parse(callbackRes.json);
    expect(account.accountId).toBe('google:owner@example.com');
    expect(account.hasDriveReadonly).toBe(false);

    const pickerRes = await api(
      'GET',
      `/integrations/google/picker-config?accountId=${encodeURIComponent(account.accountId)}`,
    );
    expect(pickerRes.status).toBe(200);
    const picker = GooglePickerConfigResponseSchema.parse(pickerRes.json);
    expect(picker.clientId).toBe('test-client-id.apps.googleusercontent.com');
    expect(picker.appId).toBe('9876543210');
    expect(picker.developerKey).toBe('AIzaTestPickerKey123');
    expect(picker.oauthToken).toContain('ya29.');
  });

  it('scope-upgrade: без OWNER → 403; с OWNER → URL с include_granted_scopes=true + drive.readonly + AuditLog', async () => {
    const accountsRes = await api('GET', '/integrations/google/accounts');
    const accounts = GoogleAccountViewSchema.array().parse(accountsRes.json);
    const account = accounts[0];
    if (!account) throw new Error('Account not found');

    actingRole = 'ADMIN';
    actingUserId = randomUUID();
    const denied = await api('POST', `/integrations/google/accounts/${account.id}/scope-upgrade`, {
      scope: 'drive.readonly',
      reason: 'drive.file did not return pre-existing photos',
    });
    expect(denied.status).toBe(403);

    actingRole = 'OWNER';
    actingUserId = LOCAL_OWNER_USER_ID;
    const allowed = await api('POST', `/integrations/google/accounts/${account.id}/scope-upgrade`, {
      scope: 'drive.readonly',
      reason: 'Нужен доступ к уже лежащим фото в папке Drive',
    });
    expect(allowed.status).toBe(200);
    const upgradeUrl = GoogleAuthUrlResponseSchema.parse(allowed.json);
    const urlObj = new URL(upgradeUrl.authUrl);
    expect(urlObj.searchParams.get('include_granted_scopes')).toBe('true');
    expect(urlObj.searchParams.get('scope')).toBe(GOOGLE_DRIVE_READONLY_SCOPE);

    // Событие в AuditLog
    const audit = await prisma.auditLog.findFirst({
      where: {
        tenantId: LOCAL_TENANT_ID,
        action: 'google.oauth.scope_upgrade',
        target: `oauth:${account.id}`,
      },
    });
    expect(audit).not.toBeNull();

    // Имитация ответа Google token endpoint с выданным drive.readonly
    nextExchangeScopes = ['openid', 'email', GOOGLE_DRIVE_FILE_SCOPE, GOOGLE_DRIVE_READONLY_SCOPE];
    const upgradedRes = await api(
      'GET',
      `/integrations/google/callback?code=upgrade-code&state=${encodeURIComponent(upgradeUrl.state)}`,
    );
    expect(upgradedRes.status).toBe(200);
    const upgraded = GoogleAccountViewSchema.parse(upgradedRes.json);
    expect(upgraded.hasDriveReadonly).toBe(true);
    expect(upgraded.scopeUpgrades[0]?.grantedAt).toBeDefined();
  });

  it('источник без нужного скоупа падает с типизированной ошибкой GOOGLE_DRIVE_SCOPE_INSUFFICIENT, а не пустым списком', async () => {
    const created = RoutineDetailSchema.parse(
      (await api('POST', '/routines', { folderId: INBOX_FOLDER_ID, name: 'No Scope Test' })).json,
    );
    const srcId = randomUUID();
    const dstId = randomUUID();

    // Подменяем у аккаунта скоупы только на openid + email (нет drive.file / drive.readonly)
    await prisma.oAuthConnection.updateMany({
      where: { tenantId: LOCAL_TENANT_ID, provider: 'google', accountEmail: 'owner@example.com' },
      data: { scopes: ['openid', 'email'] },
    });

    const saved = await api('PUT', `/routines/${created.routine.id}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'gdrive.folder.source',
          elementVersion: '1.0.0',
          label: 'GDrive Src',
          config: { accountId: 'google:owner@example.com', folderId: 'src-empty-scope' },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
        {
          id: dstId,
          elementKey: 'ui.notify.receiver',
          elementVersion: '1.0.0',
          label: 'Notify',
          config: {},
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 200, y: 0 },
        },
      ],
      edges: [{ id: randomUUID(), from: srcId, to: dstId }],
      triggers: [],
    });
    expect(saved.status).toBe(200);
    const versionId = (saved.json as { id: string }).id;
    await routines.publishVersion(LOCAL_TENANT_ID, created.routine.id, versionId, {
      userId: LOCAL_OWNER_USER_ID,
    });

    const run = RunViewSchema.parse(
      (await api('POST', `/routines/${created.routine.id}/runs`, {})).json,
    );

    await waitUntil(async () => {
      const r = RunViewSchema.parse((await api('GET', `/runs/${run.id}`)).json);
      return r.status === 'FAILED';
    });

    const failedRun = await api('GET', `/runs/${run.id}`);
    expect((failedRun.json as { error?: { code?: string } }).error?.code).toBe(
      'GOOGLE_DRIVE_SCOPE_INSUFFICIENT',
    );
    await routines.archive(LOCAL_TENANT_ID, created.routine.id, { userId: LOCAL_OWNER_USER_ID });
  });

  it('Сценарий 1: gdrive.folder.source (пагинация) → image.grayscale (1 канал, EXIF) → gdrive.folder.receiver (анти-петля) + ui.notify.receiver', async () => {
    await prisma.oAuthConnection.updateMany({
      where: { tenantId: LOCAL_TENANT_ID, provider: 'google', accountEmail: 'owner@example.com' },
      data: { scopes: ['openid', 'email', GOOGLE_DRIVE_FILE_SCOPE, GOOGLE_DRIVE_READONLY_SCOPE] },
    });

    driveFilesByFolder = new Map();
    driveFileContents = new Map();
    uploadedDriveFiles = [];

    const mkColorJpeg = async (r: number, g: number, b: number, orientation: number) =>
      sharp({ create: { width: 8, height: 6, channels: 3, background: { r, g, b } } })
        .withMetadata({ orientation })
        .jpeg({ quality: 92 })
        .toBuffer();

    const p1 = await mkColorJpeg(240, 20, 40, 6);
    const p2 = await mkColorJpeg(20, 220, 80, 1);
    const p3 = await mkColorJpeg(30, 80, 230, 8);

    driveFileContents.set('drv-1', p1);
    driveFileContents.set('drv-2', p2);
    driveFileContents.set('drv-3', p3);

    driveFilesByFolder.set('folder-src-1', [
      { id: 'drv-1', name: 'img1.jpg', mimeType: 'image/jpeg', sha256Checksum: sha256Hex(p1) },
      { id: 'drv-2', name: 'img2.jpg', mimeType: 'image/jpeg', sha256Checksum: sha256Hex(p2) },
      { id: 'drv-3', name: 'img3.jpg', mimeType: 'image/jpeg', sha256Checksum: sha256Hex(p3) },
      {
        id: 'drv-own',
        name: 'already_bw.jpg',
        mimeType: 'image/jpeg',
        appProperties: { elsyncRunId: 'old-run' },
      },
    ]);
    driveFilesByFolder.set('folder-dst-1', []);

    const created = RoutineDetailSchema.parse(
      (await api('POST', '/routines', { folderId: INBOX_FOLDER_ID, name: 'Ч/б фото GDrive' })).json,
    );
    const routineId = created.routine.id;
    const srcId = randomUUID();
    const bwId = randomUUID();
    const dstId = randomUUID();
    const uiId = randomUUID();

    const saved = await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'gdrive.folder.source',
          elementVersion: '1.0.0',
          label: 'Google Drive Фото',
          config: { accountId: 'google:owner@example.com', folderId: 'folder-src-1' },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
        {
          id: bwId,
          elementKey: 'image.grayscale',
          elementVersion: '1.0.0',
          label: 'Ч/б sharp',
          config: { provider: 'local', nameTemplate: '{name}_bw{ext}' },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 200, y: 0 },
        },
        {
          id: dstId,
          elementKey: 'gdrive.folder.receiver',
          elementVersion: '1.0.0',
          label: 'Drive ЧБ',
          config: {
            accountId: 'google:owner@example.com',
            folderId: 'folder-dst-1',
            nameTemplate: '{name}{ext}',
          },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 400, y: -50 },
        },
        {
          id: uiId,
          elementKey: 'ui.notify.receiver',
          elementVersion: '1.0.0',
          label: 'Уведомление',
          config: { title: 'Готово ч/б' },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 400, y: 80 },
        },
      ],
      edges: [
        { id: randomUUID(), from: srcId, to: bwId },
        { id: randomUUID(), from: bwId, to: dstId },
        { id: randomUUID(), from: bwId, to: uiId },
      ],
      triggers: [],
    });
    expect(saved.status).toBe(200);
    const versionId = (saved.json as { id: string }).id;
    await routines.publishVersion(LOCAL_TENANT_ID, routineId, versionId, {
      userId: LOCAL_OWNER_USER_ID,
    });

    const run = RunViewSchema.parse((await api('POST', `/routines/${routineId}/runs`, {})).json);
    await waitUntil(async () => {
      const r = RunViewSchema.parse((await api('GET', `/runs/${run.id}`)).json);
      return r.status === 'SUCCEEDED';
    });

    const finishedRun = RunViewSchema.parse((await api('GET', `/runs/${run.id}`)).json);
    expect(finishedRun.itemsTotal).toBe(3);
    expect(finishedRun.itemsDone).toBe(3);

    expect(uploadedDriveFiles.map((f) => f.name).sort()).toEqual([
      'img1_bw.jpg',
      'img2_bw.jpg',
      'img3_bw.jpg',
    ]);
    for (const up of uploadedDriveFiles) {
      expect(up.appProperties?.['elsyncRunId']).toBe(run.id);
      const meta = await sharp(up.buffer).metadata();
      expect(meta.channels).toBe(1);
    }

    const upImg1 = uploadedDriveFiles.find((f) => f.name === 'img1_bw.jpg');
    const upImg3 = uploadedDriveFiles.find((f) => f.name === 'img3_bw.jpg');
    if (!upImg1 || !upImg3) throw new Error('Missing uploaded BW images');
    expect((await sharp(upImg1.buffer).metadata()).orientation).toBe(6);
    expect((await sharp(upImg3.buffer).metadata()).orientation).toBe(8);

    // Собственные загруженные файлы игнорируются listFolderFiles (анти-петля)
    const listedDst = await driveClient.listFolderFiles(
      LOCAL_TENANT_ID,
      'google:owner@example.com',
      'folder-dst-1',
    );
    expect(listedDst).toEqual([]);

    // Удаление аккаунта чистит и OAuthConnection, и Secret
    const accounts = GoogleAccountViewSchema.array().parse(
      (await api('GET', '/integrations/google/accounts')).json,
    );
    const firstAcc = accounts[0];
    if (!firstAcc) throw new Error('Account missing before delete');
    const delRes = await api('DELETE', `/integrations/google/accounts/${firstAcc.id}`);
    expect(delRes.status).toBe(204);

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });
});
