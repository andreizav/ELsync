import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { NodeInput } from '@elsync/shared';
import { FsRootsService } from '../../../devices/fs-roots.service.js';
import { sha256Hex } from '../../../triggers/dedup.service.js';
import type {
  ElementContext,
  ReceiverDeliveryResult,
  ReceiverHandler,
} from '../../element-handler.js';
import { applyNameTemplate, readStreamToBuffer, sanitizeFileName } from '../../file-helpers.js';

export interface LocalFolderReceiverConfig {
  path: string;
  nameTemplate?: string;
}

export function createLocalFolderReceiverHandler(fsRoots: FsRootsService): ReceiverHandler {
  return {
    async deliver(input: NodeInput, ctx: ElementContext): Promise<ReceiverDeliveryResult> {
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
      const writtenSha256 = sha256Hex(await readFile(destPath));

      return {
        receipt: { ref: destPath, sha256: writtenSha256, verified: writtenSha256 === sha256 },
        deliveredRef: destPath,
        meta: { sha256, sizeBytes: String(buf.byteLength) },
      };
    },
  };
}
