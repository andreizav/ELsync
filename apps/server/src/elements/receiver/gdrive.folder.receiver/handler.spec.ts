import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FileRef, NodeInput } from '@elsync/shared';
import { describe, expect, it, vi } from 'vitest';
import type { GoogleDriveClientService } from '../../../integrations/google/google-drive.service.js';
import { sha256Hex } from '../../../triggers/dedup.service.js';
import type { ElementContext } from '../../element-handler.js';
import { createGdriveFolderReceiverHandler } from './handler.js';

const DATA = Buffer.from('photo-bytes');
const fileRef = { name: 'a.jpg', mime: 'image/jpeg' } as unknown as FileRef;

function makeCtx(): ElementContext {
  return {
    origin: { tenantId: 'owner', namespace: 'routine:r', runId: randomUUID() },
    node: { config: { accountId: 'acc', folderId: 'fold' } },
    artifacts: { read: () => Readable.from([DATA]) },
    ledger: { expectWrite: vi.fn(async () => {}) },
  } as unknown as ElementContext;
}

const input = {
  current: { kind: 'image', itemKey: 'a', files: [fileRef], meta: {}, lineage: [] },
} as unknown as NodeInput;

describe('gdrive.folder.receiver — квитанция Verify-Before-Delete (U03)', () => {
  it('sha256Checksum от Drive совпал — verified, без скачивания', async () => {
    const drive = {
      uploadFile: vi.fn(async () => ({ id: 'f1', name: 'a.jpg', sha256Checksum: sha256Hex(DATA) })),
      downloadFile: vi.fn(),
    } as unknown as GoogleDriveClientService;
    const out = await createGdriveFolderReceiverHandler(drive).deliver(input, makeCtx());
    expect(out.receipt).toEqual({ ref: 'gdrive:f1', sha256: sha256Hex(DATA), verified: true });
    expect(drive.downloadFile).not.toHaveBeenCalled();
  });

  it('Drive не отдал хэш — скачивает копию; повреждённая копия → verified=false', async () => {
    const drive = {
      uploadFile: vi.fn(async () => ({ id: 'f2', name: 'a.jpg' })),
      downloadFile: vi.fn(async () => ({
        buffer: Buffer.from('x'),
        sha256: sha256Hex(Buffer.from('x')),
      })),
    } as unknown as GoogleDriveClientService;
    const out = await createGdriveFolderReceiverHandler(drive).deliver(input, makeCtx());
    expect(drive.downloadFile).toHaveBeenCalledWith('owner', 'acc', 'f2');
    expect(out.receipt?.verified).toBe(false);
  });
});
