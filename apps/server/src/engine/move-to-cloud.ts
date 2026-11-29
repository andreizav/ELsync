import { ElsyncError } from '../common/elsync-error.js';
import type { ReceiverDeliveryResult, TransferReceipt } from '../elements/element-handler.js';

/** Режим источника `local.folder.source` (§5.4, U03). */
export type TransferMode = 'COPY' | 'MOVE_TO_CLOUD';

export function readTransferMode(sourceConfig: unknown): TransferMode {
  const mode =
    sourceConfig && typeof sourceConfig === 'object'
      ? (sourceConfig as { transferMode?: unknown }).transferMode
      : undefined;
  return mode === 'MOVE_TO_CLOUD' ? 'MOVE_TO_CLOUD' : 'COPY';
}

/**
 * Verify-Before-Delete, шаг приёмника: в режиме `MOVE_TO_CLOUD` доставка без подтверждённой
 * квитанции — сбой шага (ретраи → `PAUSED_ALERT` с retry / skip_step / abort_run).
 * Поэтому `SUCCEEDED`-шаг приёмника такого item всегда означает сверенную копию.
 */
export function requireVerifiedReceipt(
  result: ReceiverDeliveryResult | undefined,
  elementKey: string,
): TransferReceipt {
  const receipt = result?.receipt;
  if (!receipt) {
    throw new ElsyncError(
      'TRANSFER_RECEIPT_MISSING',
      `Приёмник ${elementKey} не подтверждает копию — MOVE_TO_CLOUD не удалит оригинал`,
      { elementKey },
    );
  }
  if (!receipt.verified) {
    throw new ElsyncError(
      'TRANSFER_VERIFY_FAILED',
      `SHA-256 копии в приёмнике не совпал с отправленными данными (${receipt.ref})`,
      { elementKey, ref: receipt.ref, remoteSha256: receipt.sha256 },
    );
  }
  return receipt;
}

export type LocalDeleteDecision =
  { action: 'delete'; sourcePath: string } | { action: 'keep'; reason: string };

/**
 * Удаление оригинала после того, как все приёмники item отработали успешно: только если файл
 * по-прежнему тот, что был прочитан (иначе новая версия потерялась бы без копии).
 */
export function decideLocalDelete(params: {
  sourcePath: unknown;
  contentSha256: unknown;
  currentSha256: string | null;
}): LocalDeleteDecision {
  const { sourcePath, contentSha256, currentSha256 } = params;
  if (typeof sourcePath !== 'string' || typeof contentSha256 !== 'string') {
    return { action: 'keep', reason: 'нет пути или SHA-256 исходного файла' };
  }
  if (currentSha256 === null) {
    return { action: 'keep', reason: 'исходный файл уже отсутствует' };
  }
  if (currentSha256 !== contentSha256) {
    return { action: 'keep', reason: 'исходный файл изменился после чтения' };
  }
  return { action: 'delete', sourcePath };
}
