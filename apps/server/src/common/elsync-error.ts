import type { ErrorBody } from '@elsync/shared';

/** Доменная ошибка с машинным кодом (`{ code, message, details }`), не строка (elsync-core §3). */
export class ElsyncError extends Error {
  override readonly name = 'ElsyncError';

  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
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
