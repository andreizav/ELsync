import { randomUUID } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { PayloadKind, PipelineDataPayload } from '@elsync/shared';
import { watch as chokidarWatch } from 'chokidar';
import { FsRootsService, isTempFileName } from '../../../devices/fs-roots.service.js';
import { DedupService, sha256Hex } from '../../../triggers/dedup.service.js';
import { TriggerBatchService } from '../../../triggers/trigger-batch.service.js';
import { WriteLedgerService } from '../../../triggers/write-ledger.service.js';
import type { ElementContext, SourceHandler } from '../../element-handler.js';

export interface LocalFolderSourceConfig {
  path: string;
  glob?: string;
  debounceMs?: number;
}

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tiff', '.svg']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.ogg', '.opus', '.m4a', '.flac', '.webm']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.avi']);

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tiff': 'image/tiff',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
};

export function detectFileKindAndMime(filePath: string): { kind: PayloadKind; mime: string } {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
  if (IMAGE_EXT.has(ext)) return { kind: 'image', mime };
  if (AUDIO_EXT.has(ext)) return { kind: 'audio', mime };
  if (VIDEO_EXT.has(ext)) return { kind: 'video', mime };
  return { kind: 'file', mime };
}

export function matchGlob(relativePosixPath: string, pattern: string | undefined): boolean {
  if (!pattern || pattern.trim() === '') return true;
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '@@GLOBSTAR_SLASH@@')
    .replace(/\*\*/g, '@@GLOBSTAR@@')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/@@GLOBSTAR_SLASH@@/g, '(?:.+/)?')
    .replace(/@@GLOBSTAR@@/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(relativePosixPath);
}

async function listFolderFiles(
  rootDir: string,
  globPattern: string | undefined,
): Promise<string[]> {
  const recursive = Boolean(globPattern?.includes('**'));
  const results: string[] = [];

  async function walk(dir: string): Promise<void> {
    const dirents = await readdir(dir, { withFileTypes: true });
    for (const dirent of dirents) {
      if (isTempFileName(dirent.name)) continue;
      const fullPath = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        if (recursive) await walk(fullPath);
        continue;
      }
      if (!dirent.isFile()) continue;
      const rel = path.relative(rootDir, fullPath).split(path.sep).join('/');
      if (matchGlob(rel, globPattern)) {
        results.push(fullPath);
      }
    }
  }

  await walk(rootDir);
  results.sort();
  return results;
}

export function createLocalFolderSourceHandler(deps: {
  fsRoots: FsRootsService;
  dedup: DedupService;
  writeLedger: WriteLedgerService;
  batchStore: TriggerBatchService;
}): SourceHandler {
  const { fsRoots, dedup, writeLedger, batchStore } = deps;

  async function buildFilePayload(
    ctx: ElementContext,
    filePath: string,
  ): Promise<PipelineDataPayload> {
    const buf = await readFile(filePath);
    const contentSha256 = sha256Hex(buf);
    const normalizedPath = await dedup.normalizeLocalPath(filePath);
    const { kind, mime } = detectFileKindAndMime(filePath);
    const fileRef = await ctx.artifacts.write(path.basename(filePath), buf, mime);

    return {
      payloadId: randomUUID(),
      origin: ctx.origin,
      kind,
      itemKey: normalizedPath,
      files: [fileRef],
      meta: {
        normalizedPathOrId: normalizedPath,
        sourcePath: filePath,
        contentSha256,
      },
      lineage: [],
      producedBy: {
        nodeId: ctx.node.id,
        elementKey: 'local.folder.source',
        elementVersion: '1.0.0',
      },
      createdAt: new Date().toISOString(),
    };
  }

  return {
    async countHint(ctx: ElementContext): Promise<number | undefined> {
      const cfg = ctx.node.config as LocalFolderSourceConfig;
      const rootDir = await fsRoots.assertInsideRoots(cfg.path);
      const files = await listFolderFiles(rootDir, cfg.glob);
      return files.length;
    },

    async *enumerate(ctx: ElementContext): AsyncIterable<PipelineDataPayload> {
      const cfg = ctx.node.config as LocalFolderSourceConfig;
      const rootDir = await fsRoots.assertInsideRoots(cfg.path);
      const batchPaths = await batchStore.consumePaths(ctx.origin.runId);
      const candidates = batchPaths
        ? await Promise.all(
            batchPaths.map(async (p) => {
              const checked = await fsRoots.assertInsideRoots(p);
              return checked;
            }),
          )
        : await listFolderFiles(rootDir, cfg.glob);

      for (const filePath of candidates) {
        if (ctx.signal.aborted) break;
        if (isTempFileName(path.basename(filePath))) continue;
        const st = await stat(filePath).catch(() => null);
        if (!st || !st.isFile()) continue;
        const rel = path.relative(rootDir, filePath).split(path.sep).join('/');
        if (!matchGlob(rel, cfg.glob)) continue;
        yield await buildFilePayload(ctx, filePath);
      }
    },

    async watch(
      ctx: ElementContext,
      emit: (payload: PipelineDataPayload) => void,
    ): Promise<() => Promise<void>> {
      const cfg = ctx.node.config as LocalFolderSourceConfig;
      const rootDir = await fsRoots.assertInsideRoots(cfg.path);
      const stabilityThreshold = Math.max(
        50,
        Number(process.env['ELSYNC_CHOKIDAR_STABILITY_MS'] ?? 2000) || 2000,
      );
      const pollInterval = Math.max(
        25,
        Number(process.env['ELSYNC_CHOKIDAR_POLL_MS'] ?? 100) || 100,
      );

      const watcher = chokidarWatch(rootDir, {
        ignoreInitial: true,
        depth: cfg.glob?.includes('**') ? undefined : 0,
        ignored: (targetPath: string) => isTempFileName(path.basename(targetPath)),
        awaitWriteFinish: { stabilityThreshold, pollInterval },
      });

      const handleEvent = async (filePath: string): Promise<void> => {
        if (ctx.signal.aborted) return;
        const base = path.basename(filePath);
        if (isTempFileName(base)) return;
        const rel = path.relative(rootDir, filePath).split(path.sep).join('/');
        if (!matchGlob(rel, cfg.glob)) return;

        const buf = await readFile(filePath).catch(() => null);
        if (!buf) return;
        const contentSha256 = sha256Hex(buf);

        // Анти-петля: собственные записи движка игнорируются (§5.2)
        if (await writeLedger.consumeIfExpected(ctx.origin.tenantId, filePath, contentSha256)) {
          return;
        }
        emit(await buildFilePayload(ctx, filePath));
      };

      watcher.on('add', (p) => {
        void handleEvent(p);
      });
      watcher.on('change', (p) => {
        void handleEvent(p);
      });

      await new Promise<void>((resolve) => {
        watcher.once('ready', () => resolve());
      });

      return async () => {
        await watcher.close();
      };
    },
  };
}
