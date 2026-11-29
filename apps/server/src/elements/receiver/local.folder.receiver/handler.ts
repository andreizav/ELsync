import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { NodeInput } from '@elsync/shared';
import { FsRootsService } from '../../../devices/fs-roots.service.js';
import { sha256Hex } from '../../../triggers/dedup.service.js';
import type { ElementContext, ReceiverHandler } from '../../element-handler.js';

export interface LocalFolderReceiverConfig {
  path: string;
  nameTemplate?: string;
}

async function readStreamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw).replace(/[\0/\\]/g, '_');
  if (base === '' || base === '.' || base === '..') return `item-${randomUUID()}`;
  return base;
}

function applyNameTemplate(origName: string, template: string | undefined): string {
  const clean = sanitizeFileName(origName);
  if (!template) return clean;
  const ext = path.extname(clean);
  const name = ext.length > 0 ? clean.slice(0, -ext.length) : clean;
  const rendered = template.replaceAll('{name}', name).replaceAll('{ext}', ext);
  return sanitizeFileName(rendered);
}

export function createLocalFolderReceiverHandler(fsRoots: FsRootsService): ReceiverHandler {
  return {
    async deliver(
      input: NodeInput,
      ctx: ElementContext,
    ): Promise<{ deliveredRef?: string; meta?: Record<string, string> }> {
      const cfg = ctx.node.config as LocalFolderReceiverConfig;
      const destDir = await fsRoots.assertInsideRoots(cfg.path);
      await mkdir(destDir, { recursive: true });

      const firstFile = input.current.files?.[0];
      let buf: Buffer;
      let origName: string;

      if (firstFile) {
        buf = await readStreamToBuffer(ctx.artifacts.read(firstFile));
        origName = firstFile.name;
      } else if (input.current.kind === 'text' && typeof input.current.data === 'string') {
        buf = Buffer.from(input.current.data, 'utf8');
        origName = `${sanitizeFileName(input.current.itemKey)}.txt`;
      } else {
        buf = Buffer.from(JSON.stringify(input.current.data ?? {}, null, 2), 'utf8');
        origName = `${sanitizeFileName(input.current.itemKey)}.json`;
      }

      const fileName = applyNameTemplate(origName, cfg.nameTemplate);
      const destPath = await fsRoots.assertInsideRoots(path.join(destDir, fileName));
      const sha256 = sha256Hex(buf);

      // Анти-петля: регистрируем запись до помещения файла на диск (§5.2)
      await ctx.ledger.expectWrite(destPath, sha256);

      const tmpPath = path.join(destDir, `${fileName}.${randomUUID()}.elsync-tmp`);
      await writeFile(tmpPath, buf);
      await rename(tmpPath, destPath);

      return {
        deliveredRef: destPath,
        meta: { sha256, sizeBytes: String(buf.byteLength) },
      };
    },
  };
}
