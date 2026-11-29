import type { NodeInput } from '@elsync/shared';
import { GoogleDriveClientService } from '../../../integrations/google/google-drive.service.js';
import { sha256Hex } from '../../../triggers/dedup.service.js';
import type {
  ElementContext,
  ReceiverDeliveryResult,
  ReceiverHandler,
} from '../../element-handler.js';
import {
  applyNameTemplate,
  detectKindAndMimeByName,
  readStreamToBuffer,
  sanitizeFileName,
} from '../../file-helpers.js';

export interface GdriveFolderReceiverConfig {
  accountId: string;
  folderId: string;
  nameTemplate?: string;
}

export function createGdriveFolderReceiverHandler(
  drive: GoogleDriveClientService,
): ReceiverHandler {
  return {
    async deliver(input: NodeInput, ctx: ElementContext): Promise<ReceiverDeliveryResult> {
      const cfg = ctx.node.config as GdriveFolderReceiverConfig;
      const firstFile = input.current.files?.[0];

      let buf: Buffer;
      let origName: string;
      let mimeType: string;

      if (firstFile) {
        buf = await readStreamToBuffer(ctx.artifacts.read(firstFile));
        origName = firstFile.name;
        mimeType = firstFile.mime;
      } else if (input.current.kind === 'text' && typeof input.current.data === 'string') {
        buf = Buffer.from(input.current.data, 'utf8');
        origName = `${sanitizeFileName(input.current.itemKey)}.txt`;
        mimeType = 'text/plain';
      } else {
        buf = Buffer.from(JSON.stringify(input.current.data ?? {}, null, 2), 'utf8');
        origName = `${sanitizeFileName(input.current.itemKey)}.json`;
        mimeType = 'application/json';
      }

      const fileName = applyNameTemplate(origName, cfg.nameTemplate);
      const outMime = detectKindAndMimeByName(fileName, mimeType).mime;
      const sha256 = sha256Hex(buf);

      const uploaded = await drive.uploadFile(ctx.origin.tenantId, cfg.accountId, {
        folderId: cfg.folderId,
        name: fileName,
        mimeType: outMime,
        data: buf,
        runId: ctx.origin.runId,
        sha256,
      });

      await ctx.ledger.expectWrite(`gdrive:${uploaded.id}`, sha256);

      // Verify-Before-Delete (§5.4): хэш облачной копии от самого Drive; если Drive его не
      // отдал сразу — скачиваем копию и считаем сами.
      const remoteSha256 =
        uploaded.sha256Checksum?.toLowerCase() ??
        (await drive.downloadFile(ctx.origin.tenantId, cfg.accountId, uploaded.id)).sha256;

      return {
        receipt: {
          ref: `gdrive:${uploaded.id}`,
          sha256: remoteSha256,
          verified: remoteSha256 === sha256,
        },
        deliveredRef: `gdrive:${uploaded.id}`,
        meta: {
          fileId: uploaded.id,
          name: uploaded.name,
          sha256,
          sizeBytes: String(buf.byteLength),
        },
      };
    },
  };
}
