import { describe, expect, it } from 'vitest';
import { decideLocalDelete, readTransferMode, requireVerifiedReceipt } from './move-to-cloud.js';

const SHA = 'a'.repeat(64);

describe('MOVE_TO_CLOUD — Verify-Before-Delete (§5.4, U03)', () => {
  it('readTransferMode: только явный MOVE_TO_CLOUD, иначе COPY', () => {
    expect(readTransferMode({ transferMode: 'MOVE_TO_CLOUD' })).toBe('MOVE_TO_CLOUD');
    expect(readTransferMode({ transferMode: 'move' })).toBe('COPY');
    expect(readTransferMode({})).toBe('COPY');
    expect(readTransferMode(null)).toBe('COPY');
  });

  it('requireVerifiedReceipt: без квитанции или с несовпавшим SHA-256 — ошибка шага', () => {
    expect(() => requireVerifiedReceipt({ deliveredRef: 'x' }, 'r')).toThrow(
      expect.objectContaining({ code: 'TRANSFER_RECEIPT_MISSING' }),
    );
    expect(() =>
      requireVerifiedReceipt({ receipt: { ref: 'gdrive:1', sha256: SHA, verified: false } }, 'r'),
    ).toThrow(expect.objectContaining({ code: 'TRANSFER_VERIFY_FAILED' }));
    expect(
      requireVerifiedReceipt({ receipt: { ref: 'gdrive:1', sha256: SHA, verified: true } }, 'r'),
    ).toEqual({ ref: 'gdrive:1', sha256: SHA, verified: true });
  });

  it('decideLocalDelete: удаляет только неизменённый существующий оригинал', () => {
    const base = { sourcePath: '/data/in/a.jpg', contentSha256: SHA };
    expect(decideLocalDelete({ ...base, currentSha256: SHA })).toEqual({
      action: 'delete',
      sourcePath: '/data/in/a.jpg',
    });
    expect(decideLocalDelete({ ...base, currentSha256: 'b'.repeat(64) })).toMatchObject({
      action: 'keep',
    });
    expect(decideLocalDelete({ ...base, currentSha256: null })).toMatchObject({ action: 'keep' });
    expect(
      decideLocalDelete({ sourcePath: undefined, contentSha256: SHA, currentSha256: SHA }),
    ).toMatchObject({ action: 'keep' });
  });
});
