import { ElsyncError } from './elsync-error.js';

/** Ждёт promise не дольше `ms`; иначе — `ElsyncError('TIMEOUT')`. Таймер не держит процесс. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new ElsyncError('TIMEOUT', `${what}: нет ответа за ${ms} мс`)),
      ms,
    );
    timer.unref();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Короткое описание ошибки для health/логов — без стека и тел запросов. */
export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const firstLine = message.split('\n', 1)[0] ?? '';
  return firstLine.length > 200 ? `${firstLine.slice(0, 200)}…` : firstLine || 'unknown error';
}
