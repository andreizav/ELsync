import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  DeviceSchema,
  FsBrowseResponseSchema,
  RoutineDetailSchema,
  RoutineImportResponseSchema,
  RunViewSchema,
} from '@elsync/shared';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../src/app/app.module.js';
import { configureApp } from '../src/app/configure-app.js';
import {
  INBOX_FOLDER_ID,
  LOCAL_OWNER_USER_ID,
  LOCAL_SERVER_DEVICE_ID,
  LOCAL_TENANT_ID,
} from '../src/database/seed-database.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { MemoryService, QDRANT_CLIENT } from '../src/memory/memory.service.js';
import { WorkflowsService } from '../src/workflows/workflows.service.js';
import {
  DRIVE_CHANGES_CLIENT,
  TriggersService,
  type DriveChangeItem,
  type DriveChangesClient,
} from '../src/triggers/triggers.service.js';

describe('Триггеры, анти-петля, дедуп, локальные папки и устройства (T05)', () => {
  let app: INestApplication;
  let baseApi: string;
  let prisma: PrismaService;
  let routines: WorkflowsService;
  let triggers: TriggersService;
  let fsRoot: string;

  let driveTokenCounter = 1;
  let queuedDriveChanges: DriveChangeItem[] = [];

  const mockDriveClient: DriveChangesClient = {
    async getStartPageToken() {
      return `token-${driveTokenCounter++}`;
    },
    async listChanges(_tenantId, _accountId, _pageToken) {
      const changes = queuedDriveChanges;
      queuedDriveChanges = [];
      return { nextPageToken: `token-${driveTokenCounter++}`, changes };
    },
  };

  beforeAll(async () => {
    const redisUrl = inject('redisUrl');
    if (!redisUrl) {
      throw new Error('redisUrl не задан для интеграционных тестов T05');
    }
    const rawTmp = await mkdtemp(path.join(tmpdir(), 'elsync-t05-'));
    fsRoot = await realpath(rawTmp);

    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', redisUrl);
    vi.stubEnv('BULLMQ_PREFIX', `elsync_t05_${randomBytes(3).toString('hex')}`);
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('ELSYNC_FS_ROOTS', fsRoot);
    vi.stubEnv('ELSYNC_ARTIFACTS_DIR', path.join(fsRoot, '_artifacts'));
    vi.stubEnv('ELSYNC_CHOKIDAR_STABILITY_MS', '250');
    vi.stubEnv('ELSYNC_CHOKIDAR_POLL_MS', '40');
    vi.stubEnv('ENGINE_RETRY_DELAYS_MS', '20,20');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MemoryService)
      .useValue({ health: () => Promise.resolve({ status: 'ok' }) })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .overrideProvider(DRIVE_CHANGES_CLIENT)
      .useValue(mockDriveClient)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseApi = `${await app.getUrl()}/api/v1`;

    prisma = app.get(PrismaService);
    routines = app.get(WorkflowsService);
    triggers = app.get(TriggersService);
  });

  afterAll(async () => {
    try {
      await prisma?.workflowRun.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.dedupEntry.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.nodeInstance.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.triggerState.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.workflow.deleteMany({ where: { tenantId: LOCAL_TENANT_ID } });
      await prisma?.device.deleteMany({
        where: { tenantId: LOCAL_TENANT_ID, id: { not: LOCAL_SERVER_DEVICE_ID } },
      });
    } finally {
      await app?.close();
      vi.unstubAllEnvs();
      if (fsRoot) await rm(fsRoot, { recursive: true, force: true });
    }
  });

  async function api(method: string, route: string, body?: unknown) {
    const res = await fetch(`${baseApi}${route}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : undefined };
  }

  async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Таймаут ожидания (${timeoutMs} мс)`);
  }

  async function createAndPublishWatchRoutine(options: {
    name: string;
    srcPath: string;
    dstPath: string;
    nameTemplate?: string;
    debounceMs?: number;
    transferMode?: 'COPY' | 'MOVE_TO_CLOUD';
  }) {
    const created = RoutineDetailSchema.parse(
      (await api('POST', '/routines', { folderId: INBOX_FOLDER_ID, name: options.name })).json,
    );
    const routineId = created.routine.id;
    const srcId = randomUUID();
    const dstId = randomUUID();
    const trigId = randomUUID();

    const saved = await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'local.folder.source',
          elementVersion: '1.0.0',
          label: 'Local source',
          config: {
            path: options.srcPath,
            glob: '*.txt',
            ...(options.transferMode && { transferMode: options.transferMode }),
          },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
        {
          id: dstId,
          elementKey: 'local.folder.receiver',
          elementVersion: '1.0.0',
          label: 'Local receiver',
          config: {
            path: options.dstPath,
            ...(options.nameTemplate && { nameTemplate: options.nameTemplate }),
          },
          contextMode: 'result_only',
          preserveIncomingKind: true,
          status: 'DRAFT',
          approved: true,
          position: { x: 250, y: 0 },
        },
      ],
      edges: [{ id: randomUUID(), from: srcId, to: dstId }],
      triggers: [
        {
          id: trigId,
          type: 'FILE_WATCH',
          enabled: true,
          sourceNodeId: srcId,
          config: { debounceMs: options.debounceMs ?? 200 },
        },
      ],
    });
    expect(saved.status).toBe(200);
    const versionId = (saved.json as { id: string }).id;

    await routines.publishVersion(LOCAL_TENANT_ID, routineId, versionId, {
      userId: LOCAL_OWNER_USER_ID,
    });
    return { routineId, srcId, dstId, trigId, versionId };
  }

  it('5 файлов → один запуск; повтор тех же файлов → 0 items; reprocess=true переобрабатывает', async () => {
    const inDir = path.join(fsRoot, 'watch-in-1');
    const outDir = path.join(fsRoot, 'watch-out-1');
    await mkdir(inDir, { recursive: true });
    await mkdir(outDir, { recursive: true });

    const { routineId } = await createAndPublishWatchRoutine({
      name: 'Батч 5 файлов',
      srcPath: inDir,
      dstPath: outDir,
    });

    for (let i = 1; i <= 5; i++) {
      await writeFile(path.join(inDir, `doc-${i}.txt`), `content-${i}`);
    }

    await waitUntil(async () => {
      const runs = z
        .array(RunViewSchema)
        .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
      return runs.length === 1 && runs[0]?.status === 'SUCCEEDED';
    });

    const firstRuns = z
      .array(RunViewSchema)
      .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
    expect(firstRuns).toHaveLength(1);
    expect(firstRuns[0]?.triggerType).toBe('FILE_WATCH');
    expect(firstRuns[0]?.itemsDone).toBe(5);

    // Повторная запись тех же 5 файлов с тем же содержимым → 0 новых запусков/items
    for (let i = 1; i <= 5; i++) {
      await writeFile(path.join(inDir, `doc-${i}.txt`), `content-${i}`);
    }
    await new Promise((r) => setTimeout(r, 700));
    const afterDupRuns = z
      .array(RunViewSchema)
      .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
    expect(afterDupRuns).toHaveLength(1);

    // Ручной запуск без reprocess → 0 items
    const manualNoReprocess = RunViewSchema.parse(
      (await api('POST', `/routines/${routineId}/runs`, { reprocess: false })).json,
    );
    await waitUntil(async () => {
      return (
        RunViewSchema.parse((await api('GET', `/runs/${manualNoReprocess.id}`)).json).status ===
        'SUCCEEDED'
      );
    });
    expect(
      RunViewSchema.parse((await api('GET', `/runs/${manualNoReprocess.id}`)).json).itemsDone,
    ).toBe(0);

    // Ручной запуск с reprocess=true → снова обрабатывает все 5 файлов
    const manualReprocess = RunViewSchema.parse(
      (await api('POST', `/routines/${routineId}/runs`, { reprocess: true })).json,
    );
    await waitUntil(async () => {
      return (
        RunViewSchema.parse((await api('GET', `/runs/${manualReprocess.id}`)).json).status ===
        'SUCCEEDED'
      );
    });
    expect(
      RunViewSchema.parse((await api('GET', `/runs/${manualReprocess.id}`)).json).itemsDone,
    ).toBe(5);

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('U03: enabled=false останавливает FILE_WATCH и запрещает запуск (409), enabled=true возвращает', async () => {
    const inDir = path.join(fsRoot, 'watch-in-disabled');
    const outDir = path.join(fsRoot, 'watch-out-disabled');
    await mkdir(inDir, { recursive: true });
    await mkdir(outDir, { recursive: true });
    const { routineId } = await createAndPublishWatchRoutine({
      name: 'Выключаемая рутина',
      srcPath: inDir,
      dstPath: outDir,
    });
    const runsOf = async () =>
      z.array(RunViewSchema).parse((await api('GET', `/runs?routineId=${routineId}`)).json);

    const off = await api('PATCH', `/routines/${routineId}`, { enabled: false });
    expect(off.status).toBe(200);
    expect((off.json as { enabled: boolean }).enabled).toBe(false);

    await writeFile(path.join(inDir, 'ignored.txt'), 'disabled');
    await new Promise((r) => setTimeout(r, 700));
    expect(await runsOf()).toHaveLength(0);

    const manual = await api('POST', `/routines/${routineId}/runs`, {});
    expect(manual.status).toBe(409);
    expect((manual.json as { error: { code: string } }).error.code).toBe('ROUTINE_DISABLED');
    await expect(
      triggers.createAndDispatchRun(LOCAL_TENANT_ID, routineId, randomUUID(), 'CRON'),
    ).rejects.toMatchObject({ code: 'ROUTINE_DISABLED' });

    expect((await api('PATCH', `/routines/${routineId}`, { enabled: true })).status).toBe(200);
    await writeFile(path.join(inDir, 'picked.txt'), 'enabled');
    await waitUntil(async () => (await runsOf()).some((r) => r.triggerType === 'FILE_WATCH'));

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('U03: clone копирует граф в новую DRAFT-рутину с независимыми NodeInstance', async () => {
    const inDir = path.join(fsRoot, 'watch-in-clone');
    await mkdir(inDir, { recursive: true });
    const { routineId, versionId } = await createAndPublishWatchRoutine({
      name: 'Оригинал',
      srcPath: inDir,
      dstPath: path.join(fsRoot, 'watch-out-clone'),
    });

    const res = await api('POST', `/routines/${routineId}/clone`, {});
    expect(res.status).toBe(201);
    const clone = RoutineImportResponseSchema.parse(res.json);
    expect(clone.routine.id).not.toBe(routineId);
    expect(clone.routine.status).toBe('DRAFT');
    expect(clone.routine.name).toBe('Оригинал (копия)');
    // V3-13: граф хранится в v2 — V2-представление отдаёт канонические ключи каталога
    expect(clone.draftVersion.graph.nodes.map((n) => n.elementKey)).toEqual([
      'local.folder.trigger',
      'local.folder.destination',
    ]);

    const [originalNodes, clonedNodes] = await Promise.all([
      prisma.nodeInstance.findMany({ where: { workflowVersionId: versionId } }),
      prisma.nodeInstance.findMany({ where: { workflowVersionId: clone.draftVersion.id } }),
    ]);
    expect(clonedNodes).toHaveLength(2);
    expect(clonedNodes.every((n) => n.workflowId === clone.routine.id)).toBe(true);
    const originalIds = new Set(originalNodes.map((n) => n.id));
    expect(clonedNodes.some((n) => originalIds.has(n.id))).toBe(false);

    // Правка клона не трогает оригинал.
    await prisma.nodeInstance.updateMany({
      where: { workflowVersionId: clone.draftVersion.id },
      data: { label: 'изменён в клоне' },
    });
    const untouched = await prisma.nodeInstance.findMany({
      where: { workflowVersionId: versionId },
    });
    expect(untouched.some((n) => n.label === 'изменён в клоне')).toBe(false);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'routine.clone', target: `routine:${clone.routine.id}` },
    });
    expect(audit).not.toBeNull();

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('U03: MOVE_TO_CLOUD удаляет оригинал после сверки SHA-256 и не трогает его при сбое приёмника', async () => {
    const inDir = path.join(fsRoot, 'move-in');
    const outDir = path.join(fsRoot, 'move-out');
    await mkdir(inDir, { recursive: true });
    await mkdir(outDir, { recursive: true });
    const { routineId } = await createAndPublishWatchRoutine({
      name: 'Перенос в облако',
      srcPath: inDir,
      dstPath: outDir,
      transferMode: 'MOVE_TO_CLOUD',
    });
    const okPath = path.join(inDir, 'move-ok.txt');
    await writeFile(okPath, 'move me');
    await waitUntil(async () => {
      const runs = z
        .array(RunViewSchema)
        .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
      return runs.some((r) => r.status === 'SUCCEEDED' && r.itemsDone === 1);
    });
    await waitUntil(async () => !existsSync(okPath));
    expect(await readFile(path.join(outDir, 'move-ok.txt'), 'utf8')).toBe('move me');
    const receipt = await prisma.auditLog.findFirst({
      where: { action: 'delivery.move_to_cloud', tenantId: LOCAL_TENANT_ID },
      orderBy: { at: 'desc' },
    });
    expect(receipt?.details).toMatchObject({
      receipts: [expect.objectContaining({ verified: true })],
    });
    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });

    // Приёмник пишет за пределы ELSYNC_FS_ROOTS → шаг падает → PAUSED_ALERT, оригинал на месте.
    const failIn = path.join(fsRoot, 'move-fail-in');
    await mkdir(failIn, { recursive: true });
    const broken = await createAndPublishWatchRoutine({
      name: 'Перенос со сбоем',
      srcPath: failIn,
      dstPath: path.join(path.dirname(fsRoot), `outside-${randomUUID()}`),
      transferMode: 'MOVE_TO_CLOUD',
    });
    const keepPath = path.join(failIn, 'keep-me.txt');
    await writeFile(keepPath, 'do not delete');
    await waitUntil(async () => {
      const runs = z
        .array(RunViewSchema)
        .parse((await api('GET', `/runs?routineId=${broken.routineId}`)).json);
      return runs.some((r) => r.status === 'PAUSED_ALERT');
    });
    expect(existsSync(keepPath)).toBe(true);
    await routines.archive(LOCAL_TENANT_ID, broken.routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('анти-петля: receiver пишет в ту же наблюдаемую папку → новых запусков нет', async () => {
    const sharedDir = path.join(fsRoot, 'watch-loop');
    await mkdir(sharedDir, { recursive: true });

    const { routineId } = await createAndPublishWatchRoutine({
      name: 'Анти-петля в одной папке',
      srcPath: sharedDir,
      dstPath: sharedDir,
      nameTemplate: '{name}_copy{ext}',
    });

    await writeFile(path.join(sharedDir, 'origin.txt'), 'loop-safe-content');

    await waitUntil(async () => {
      const runs = z
        .array(RunViewSchema)
        .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
      return runs.length === 1 && runs[0]?.status === 'SUCCEEDED';
    });

    // Проверяем, что выходной файл реально появился в той же папке
    const copied = await readFile(path.join(sharedDir, 'origin_copy.txt'), 'utf8');
    expect(copied).toBe('loop-safe-content');

    // Ждём > stabilityThreshold + debounceMs — второй запуск не должен возникнуть!
    await new Promise((r) => setTimeout(r, 800));
    const runs = z
      .array(RunViewSchema)
      .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
    expect(runs).toHaveLength(1);

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('недописанный файл (запись по частям) не берётся до стабилизации', async () => {
    const inDir = path.join(fsRoot, 'watch-partial-in');
    const outDir = path.join(fsRoot, 'watch-partial-out');
    await mkdir(inDir, { recursive: true });
    await mkdir(outDir, { recursive: true });

    const { routineId } = await createAndPublishWatchRoutine({
      name: 'Частичная запись',
      srcPath: inDir,
      dstPath: outDir,
    });

    const target = path.join(inDir, 'slow.txt');
    const fh = await open(target, 'w');
    await fh.write('part1-');
    await new Promise((r) => setTimeout(r, 150));
    await fh.write('part2-');
    await new Promise((r) => setTimeout(r, 150));
    await fh.write('part3');
    await fh.close();

    await waitUntil(async () => {
      const runs = z
        .array(RunViewSchema)
        .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
      return runs.length === 1 && runs[0]?.status === 'SUCCEEDED';
    });

    const outContent = await readFile(path.join(outDir, 'slow.txt'), 'utf8');
    expect(outContent).toBe('part1-part2-part3');

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('публикация v2 без смены источника переносит cursor, со сменой папки — сбрасывает cursor', async () => {
    const dirA = path.join(fsRoot, 'cursor-a');
    const dirB = path.join(fsRoot, 'cursor-b');
    const outDir = path.join(fsRoot, 'cursor-out');
    await mkdir(dirA, { recursive: true });
    await mkdir(dirB, { recursive: true });
    await mkdir(outDir, { recursive: true });

    const {
      routineId,
      srcId,
      dstId,
      trigId,
      versionId: v1Id,
    } = await createAndPublishWatchRoutine({
      name: 'Перенос курсора',
      srcPath: dirA,
      dstPath: outDir,
    });

    // Задаём cursor у v1
    await prisma.triggerState.updateMany({
      where: { workflowVersionId: v1Id, triggerKey: srcId },
      data: { cursor: { lastPage: 'cursor-v1' } },
    });

    // Публикуем v2 с тем же источником (dirA), меняем только label приёмника
    const v2Res = await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'local.folder.source',
          elementVersion: '1.0.0',
          label: 'Local source',
          config: { path: dirA, glob: '*.txt' },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
        {
          id: dstId,
          elementKey: 'local.folder.receiver',
          elementVersion: '1.0.0',
          label: 'Local receiver v2',
          config: { path: outDir },
          contextMode: 'result_only',
          preserveIncomingKind: true,
          status: 'DRAFT',
          approved: true,
          position: { x: 250, y: 0 },
        },
      ],
      edges: [{ id: randomUUID(), from: srcId, to: dstId }],
      triggers: [
        {
          id: trigId,
          type: 'FILE_WATCH',
          enabled: true,
          sourceNodeId: srcId,
          config: { debounceMs: 200 },
        },
      ],
    });
    const v2Id = (v2Res.json as { id: string }).id;
    await routines.publishVersion(LOCAL_TENANT_ID, routineId, v2Id, {
      userId: LOCAL_OWNER_USER_ID,
    });

    const trigV2 = await prisma.triggerState.findUniqueOrThrow({
      where: { workflowVersionId_triggerKey: { workflowVersionId: v2Id, triggerKey: srcId } },
    });
    expect(trigV2.cursor).toEqual({ lastPage: 'cursor-v1' });

    // Публикуем v3 со сменой папки источника на dirB → cursor должен сброситься в null
    const v3Res = await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'local.folder.source',
          elementVersion: '1.0.0',
          label: 'Local source v3',
          config: { path: dirB, glob: '*.txt' },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
        {
          id: dstId,
          elementKey: 'local.folder.receiver',
          elementVersion: '1.0.0',
          label: 'Local receiver v3',
          config: { path: outDir },
          contextMode: 'result_only',
          preserveIncomingKind: true,
          status: 'DRAFT',
          approved: true,
          position: { x: 250, y: 0 },
        },
      ],
      edges: [{ id: randomUUID(), from: srcId, to: dstId }],
      triggers: [
        {
          id: trigId,
          type: 'FILE_WATCH',
          enabled: true,
          sourceNodeId: srcId,
          config: { debounceMs: 200 },
        },
      ],
    });
    const v3Id = (v3Res.json as { id: string }).id;
    await routines.publishVersion(LOCAL_TENANT_ID, routineId, v3Id, {
      userId: LOCAL_OWNER_USER_ID,
    });

    const trigV3 = await prisma.triggerState.findUniqueOrThrow({
      where: { workflowVersionId_triggerKey: { workflowVersionId: v3Id, triggerKey: srcId } },
    });
    expect(trigV3.cursor).toBeNull();

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('DRIVE_CHANGES polling-каркас: сохраняет startPageToken и игнорирует собственные файлы', async () => {
    const created = RoutineDetailSchema.parse(
      (await api('POST', '/routines', { folderId: INBOX_FOLDER_ID, name: 'Drive Poll' })).json,
    );
    const routineId = created.routine.id;
    const srcId = randomUUID();
    const trigId = randomUUID();

    const saved = await api('PUT', `/routines/${routineId}/draft-graph`, {
      schemaVersion: 1,
      nodes: [
        {
          id: srcId,
          elementKey: 'gdrive.folder.source',
          elementVersion: '1.0.0',
          label: 'GDrive',
          config: { accountId: 'google:owner@example.com', folderId: 'drv-folder-1', pollSec: 60 },
          contextMode: 'result_only',
          status: 'DRAFT',
          approved: true,
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
      triggers: [
        {
          id: trigId,
          type: 'DRIVE_CHANGES',
          enabled: true,
          sourceNodeId: srcId,
          config: { pollSec: 60 },
        },
      ],
    });
    const versionId = (saved.json as { id: string }).id;
    await routines.publishVersion(LOCAL_TENANT_ID, routineId, versionId, {
      userId: LOCAL_OWNER_USER_ID,
    });

    const trigRow = await prisma.triggerState.findUniqueOrThrow({
      where: { workflowVersionId_triggerKey: { workflowVersionId: versionId, triggerKey: srcId } },
    });

    // Первый вызов инициализирует startPageToken
    expect(await triggers.pollDriveChangesOnce(trigRow.id)).toBe(false);
    // Второй вызов с собственным файлом (appProperties.elsyncRunId) → игнорируется
    queuedDriveChanges = [
      {
        fileId: 'f-own',
        name: 'own.jpg',
        parents: ['drv-folder-1'],
        appProperties: { elsyncRunId: 'r1' },
      },
    ];
    expect(await triggers.pollDriveChangesOnce(trigRow.id)).toBe(false);
    // Третий вызов с внешним файлом → ставит DRIVE_CHANGES запуск
    queuedDriveChanges = [{ fileId: 'f-ext', name: 'ext.jpg', parents: ['drv-folder-1'] }];
    expect(await triggers.pollDriveChangesOnce(trigRow.id)).toBe(true);

    const runs = z
      .array(RunViewSchema)
      .parse((await api('GET', `/runs?routineId=${routineId}`)).json);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.triggerType).toBe('DRIVE_CHANGES');

    await routines.archive(LOCAL_TENANT_ID, routineId, { userId: LOCAL_OWNER_USER_ID });
  });

  it('GET /fs/browse с ../ за пределы ELSYNC_FS_ROOTS → 403; GET/POST/PATCH /devices', async () => {
    const inside = await api('GET', `/fs/browse?path=${encodeURIComponent(fsRoot)}`);
    expect(inside.status).toBe(200);
    expect(FsBrowseResponseSchema.parse(inside.json).deviceId).toBe(LOCAL_SERVER_DEVICE_ID);

    const escape = await api(
      'GET',
      `/fs/browse?path=${encodeURIComponent(path.join(fsRoot, '../etc'))}`,
    );
    expect(escape.status).toBe(403);

    const devicesRes = await api('GET', '/devices');
    expect(devicesRes.status).toBe(200);
    const list = z.array(DeviceSchema).parse(devicesRes.json);
    expect(list.some((d) => d.id === LOCAL_SERVER_DEVICE_ID && d.category === 'SERVER')).toBe(true);

    const created = await api('POST', '/devices', {
      name: 'Intel NUC',
      category: 'SERVER',
      networkPolicy: 'TAILSCALE',
    });
    expect(created.status).toBe(201);
    const nuc = DeviceSchema.parse(created.json);
    const patched = await api('PATCH', `/devices/${nuc.id}`, { status: 'ONLINE' });
    expect(patched.status).toBe(200);
    expect(DeviceSchema.parse(patched.json).status).toBe('ONLINE');
  });
});
