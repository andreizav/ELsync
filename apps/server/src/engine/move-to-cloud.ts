import { ElsyncError } from '../common/elsync-error.js';
import type { ReceiverDeliveryResult, TransferReceipt } from '../nodes/node-handler.js';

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

/**
 * Квитанция Destination в режиме `MOVE_TO_CLOUD` (V3-13): сверенная копия И её SHA-256 равен
 * SHA-256 оригинала (`contentSha256` триггера). Иначе — сбой шага (ретраи → `PAUSED_ALERT`).
 */
export function requireMatchingReceipt(
  result: ReceiverDeliveryResult | undefined,
  elementKey: string,
  sourceSha256: string | undefined,
): TransferReceipt {
  const receipt = requireVerifiedReceipt(result, elementKey);
  if (sourceSha256 !== undefined && receipt.sha256 !== sourceSha256) {
    throw new ElsyncError(
      'TRANSFER_VERIFY_FAILED',
      `SHA-256 копии (${receipt.ref}) не совпал с SHA-256 оригинала`,
      { elementKey, ref: receipt.ref, remoteSha256: receipt.sha256, sourceSha256 },
    );
  }
  return receipt;
}

export type MoveReceiptsVerdict =
  | { ok: true; receipts: TransferReceipt[] }
  | {
      ok: false;
      receipts: TransferReceipt[];
      error: { code: 'TRANSFER_RECEIPT_MISSING' | 'TRANSFER_VERIFY_FAILED'; message: string };
    };

/**
 * Итог item перед удалением оригинала (V3-13): удалять можно, только если КАЖДАЯ активированная
 * ветка Destination этого rootItemId вернула квитанцию `{ verified: true, sha256 === source }`.
 * Неактивная ветка If в список не попадает и ошибкой не считается; ни одной доставки — ошибка.
 */
export function checkMoveReceipts(
  destinations: ReadonlyArray<{ nodeKey: string; receipts: ReadonlyArray<TransferReceipt | null> }>,
  sourceSha256: string | undefined,
): MoveReceiptsVerdict {
  const receipts = destinations.flatMap((d) =>
    d.receipts.filter((r): r is TransferReceipt => r !== null),
  );
  if (destinations.length === 0) {
    return {
      ok: false,
      receipts,
      error: {
        code: 'TRANSFER_RECEIPT_MISSING',
        message: 'Ни одна ветка Destination не доставила item — оригинал не удаляется',
      },
    };
  }
  for (const d of destinations) {
    if (d.receipts.length === 0 || d.receipts.some((r) => r === null)) {
      return {
        ok: false,
        receipts,
        error: {
          code: 'TRANSFER_RECEIPT_MISSING',
          message: `Destination ${d.nodeKey} не вернул квитанцию — оригинал не удаляется`,
        },
      };
    }
    const bad = d.receipts.find(
      (r) => r !== null && (!r.verified || sourceSha256 === undefined || r.sha256 !== sourceSha256),
    );
    if (bad) {
      return {
        ok: false,
        receipts,
        error: {
          code: 'TRANSFER_VERIFY_FAILED',
          message: `Квитанция ${d.nodeKey} не совпала с SHA-256 оригинала — оригинал не удаляется`,
        },
      };
    }
  }
  return { ok: true, receipts };
}
