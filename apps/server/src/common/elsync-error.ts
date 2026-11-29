import type { ErrorBody } from '@elsync/shared';

/** Доменная ошибка с машинным кодом (`{ code, message, details }`), не строка (elsync-core §3). */
export class ElsyncError extends Error {
  override readonly name = 'ElsyncError';
  /** HTTP-статус для REST; не задан — выводится из кода (`httpStatusForCode`). */
  readonly status: number | undefined;

  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.status = options.status;
  }

  toBody(): ErrorBody {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

/** Обязательная переменная окружения; без неё сервис не стартует (fail fast). */
export function requireEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name]?.trim();
  if (!value)
    throw new ElsyncError('CONFIG_MISSING', `Переменная окружения ${name} не задана`, { name });
  return value;
}

/** Статус по соглашению об именах кодов, если ошибка не задала его явно. */
export function httpStatusForCode(code: string): number {
  if (code === 'UNAUTHENTICATED') return 401;
  if (code === 'FORBIDDEN' || code.endsWith('_FORBIDDEN') || code === 'TENANT_MISMATCH') return 403;
  if (code === 'NOT_FOUND' || code.endsWith('_NOT_FOUND')) return 404;
  if (/(?:^|_)(?:CONFLICT|IN_USE|EXISTS)$/.test(code)) return 409;
  if (/(?:^|_)(?:INVALID|REQUIRED|VALIDATION_FAILED)$/.test(code)) return 400;
  return 500;
}
