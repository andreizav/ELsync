import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { FsRootsService } from './fs-roots.service.js';

describe('FsRootsService', () => {
  let rootDir: string;
  let service: FsRootsService;

  beforeAll(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'elsync-fs-unit-'));
    await mkdir(path.join(rootDir, 'photos'), { recursive: true });
    await writeFile(path.join(rootDir, 'a.txt'), 'ok');
    await writeFile(path.join(rootDir, 'tmp.elsync-tmp'), 'ignore');
    vi.stubEnv('ELSYNC_FS_ROOTS', rootDir);

    const fakePrisma = {
      device: { findFirst: async ({ where }: { where: { id: string } }) => ({ id: where.id }) },
    } as unknown as PrismaService;
    service = new FsRootsService(fakePrisma);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(rootDir, { recursive: true, force: true });
  });

  it('отклоняет выход за пределы ELSYNC_FS_ROOTS через ../ или относительный путь (403)', async () => {
    await expect(service.assertInsideRoots(path.join(rootDir, '../etc/passwd'))).rejects.toThrow(
      ElsyncError,
    );
    await expect(service.assertInsideRoots('relative/path')).rejects.toThrow(ElsyncError);
    await expect(service.browse('local', { path: `${rootDir}/../../` })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('возвращает папки и файлы внутри корня, скрывая временные файлы', async () => {
    const res = await service.browse('local', {});
    expect(res.entries.map((e) => e.name)).toEqual(['photos', 'a.txt']);
    expect(res.parentPath).toBeNull();
  });
});
