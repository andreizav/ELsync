import { randomUUID } from 'node:crypto';
import type { PipelineDataPayload } from '@elsync/shared';
import { GoogleDriveClientService } from '../../../integrations/google/google-drive.service.js';
import { WriteLedgerService } from '../../../triggers/write-ledger.service.js';
import type { ElementContext, SourceHandler } from '../../element-handler.js';
import { detectKindAndMimeByName } from '../../file-helpers.js';

export interface GdriveFolderSourceConfig {
  accountId: string;
  folderId: string;
  pollSec?: number;
}

export function createGdriveFolderSourceHandler(deps: {
  drive: GoogleDriveClientService;
  writeLedger: WriteLedgerService;
}): SourceHandler {
  const { drive, writeLedger } = deps;

  return {
    async countHint(ctx: ElementContext): Promise<number | undefined> {
      const cfg = ctx.node.config as GdriveFolderSourceConfig;
      const files = await drive.listFolderFiles(ctx.origin.tenantId, cfg.accountId, cfg.folderId);
      return files.length;
    },

    async *enumerate(ctx: ElementContext): AsyncIterable<PipelineDataPayload> {
      const cfg = ctx.node.config as GdriveFolderSourceConfig;
      const files = await drive.listFolderFiles(ctx.origin.tenantId, cfg.accountId, cfg.folderId);

      for (const file of files) {
        if (ctx.signal.aborted) break;

        if (
          file.sha256Checksum &&
          (await writeLedger.consumeIfExpected(
            ctx.origin.tenantId,
            `gdrive:${file.id}`,
            file.sha256Checksum,
          ))
        ) {
          continue;
        }

        const downloaded = await drive.downloadFile(ctx.origin.tenantId, cfg.accountId, file.id);
        const contentSha256 = file.sha256Checksum ?? downloaded.sha256;
        if (
          !file.sha256Checksum &&
          (await writeLedger.consumeIfExpected(
            ctx.origin.tenantId,
            `gdrive:${file.id}`,
            contentSha256,
          ))
        ) {
          continue;
        }

        const { kind, mime } = detectKindAndMimeByName(file.name, file.mimeType);
        const fileRef = await ctx.artifacts.write(file.name, downloaded.buffer, mime);
        const itemKey = `gdrive:${file.id}`;

        yield {
          payloadId: randomUUID(),
          origin: ctx.origin,
          kind,
          itemKey,
          files: [fileRef],
          meta: {
            normalizedPathOrId: itemKey,
            contentSha256,
            driveFileId: file.id,
            originalName: file.name,
            folderId: cfg.folderId,
          },
          lineage: [],
          producedBy: {
            nodeId: ctx.node.id,
            elementKey: 'gdrive.folder.source',
            elementVersion: '1.0.0',
          },
          createdAt: new Date().toISOString(),
        };
      }
    },
  };
}
