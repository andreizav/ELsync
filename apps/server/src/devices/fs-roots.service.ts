import { existsSync } from 'node:fs';
import { realpath, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import type { FsBrowseEntry, FsBrowseQuery, FsBrowseResponse } from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_SERVER_DEVICE_ID } from '../database/seed-database.js';

const TEMP_PATTERNS = [/\.elsync-tmp$/i, /^\.~/, /\.part$/i, /^\.DS_Store$/];

export function isTempFileName(name: string): boolean {
  return TEMP_PATTERNS.some((re) => re.test(name));
}

function isCaseInsensitiveFs(): boolean {
  return process.platform === 'darwin' || process.platform === 'win32';
}

function comparePathPrefix(candidate: string, root: string): boolean {
  const c = isCaseInsensitiveFs() ? candidate.toLowerCase() : candidate;
  const r = isCaseInsensitiveFs() ? root.toLowerCase() : root;
  if (c === r) return true;
  const prefix = r.endsWith(path.sep) ? r : `${r}${path.sep}`;
  return c.startsWith(prefix);
}

async function realpathWithFallback(target: string): Promise<string> {
  const abs = path.resolve(target);
  const tail: string[] = [];
  let cursor = abs;
  for (;;) {
    try {
      const real = await realpath(cursor);
      return tail.length === 0 ? real : path.join(real, ...tail.reverse());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return abs;
      tail.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

/**
 * Контроль границ ФС в пределах `ELSYNC_FS_ROOTS` и `GET /fs/browse` (§8.2, §15.2).
 */
@Injectable()
export class FsRootsService {
  constructor(private readonly prisma: PrismaService) {}

  async getRoots(): Promise<string[]> {
    const defaultRoot = existsSync('/srv/elsync/files') ? '/srv/elsync/files' : homedir();
    const raw = process.env['ELSYNC_FS_ROOTS']?.trim() || defaultRoot;
    const parts = raw
      .split(':')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const resolved = await Promise.all(parts.map((p) => realpathWithFallback(p)));
    return [...new Set(resolved)];
  }

  async assertInsideRoots(rawPath: string): Promise<string> {
    if (!rawPath || rawPath.includes('\0') || !path.isAbsolute(rawPath)) {
      throw new ElsyncError(
        'FS_PATH_FORBIDDEN',
        'Путь должен быть абсолютным и в пределах ELSYNC_FS_ROOTS',
        { path: rawPath },
        { status: 403 },
      );
    }
    const roots = await this.getRoots();
    const resolved = await realpathWithFallback(rawPath);
    const allowed = roots.some((root) => comparePathPrefix(resolved, root));
    if (!allowed) {
      throw new ElsyncError(
        'FS_PATH_FORBIDDEN',
        'Доступ к пути за пределами ELSYNC_FS_ROOTS запрещён',
        { path: rawPath },
        { status: 403 },
      );
    }
    return resolved;
  }

  async browse(tenantId: string, query: FsBrowseQuery): Promise<FsBrowseResponse> {
    const deviceId = query.deviceId ?? LOCAL_SERVER_DEVICE_ID;
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, tenantId },
      select: { id: true },
    });
    if (!device) {
      throw new ElsyncError(
        'DEVICE_NOT_FOUND',
        'Устройство не найдено',
        { deviceId },
        { status: 404 },
      );
    }

    const roots = await this.getRoots();
    const defaultRoot = roots[0] ?? '/srv/elsync/files';
    const requestedPath = query.path?.trim() || defaultRoot;
    const currentPath = await this.assertInsideRoots(requestedPath);

    let dirStat;
    try {
      dirStat = await stat(currentPath);
    } catch {
      throw new ElsyncError(
        'FS_PATH_NOT_FOUND',
        `Каталог ${currentPath} не найден`,
        { path: currentPath },
        { status: 404 },
      );
    }
    if (!dirStat.isDirectory()) {
      throw new ElsyncError(
        'FS_PATH_NOT_DIRECTORY',
        `Путь ${currentPath} не является каталогом`,
        { path: currentPath },
        { status: 400 },
      );
    }

    const dirents = await readdir(currentPath, { withFileTypes: true });
    const entries: FsBrowseEntry[] = [];
    for (const dirent of dirents) {
      if (isTempFileName(dirent.name)) continue;
      const fullPath = path.join(currentPath, dirent.name);
      if (dirent.isDirectory()) {
        entries.push({ name: dirent.name, path: fullPath, kind: 'directory' });
      } else if (dirent.isFile()) {
        const st = await stat(fullPath).catch(() => null);
        entries.push({
          name: dirent.name,
          path: fullPath,
          kind: 'file',
          ...(st && {
            sizeBytes: st.size,
            modifiedAt: st.mtime.toISOString(),
          }),
        });
      }
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const isRoot = roots.some((r) =>
      isCaseInsensitiveFs() ? r.toLowerCase() === currentPath.toLowerCase() : r === currentPath,
    );
    const parentCandidate = isRoot ? null : path.dirname(currentPath);
    const parentPath =
      parentCandidate && roots.some((r) => comparePathPrefix(parentCandidate, r))
        ? parentCandidate
        : null;

    return {
      deviceId,
      currentPath,
      parentPath,
      roots,
      entries,
    };
  }
}
