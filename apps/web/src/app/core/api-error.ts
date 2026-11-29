/**
 * Текст ошибки для пользователя: `ElsyncError` из тела REST (`{ error: { code, message } }`),
 * иначе сообщение исключения. `HttpErrorResponse` не наследует `Error`, поэтому тело — первым.
 */
export function apiErrorMessage(error: unknown, fallback?: string): string {
  const body = (error as { error?: { error?: { message?: unknown } } } | null)?.error?.error;
  if (typeof body?.message === 'string' && body.message.trim() !== '') return body.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback ?? String(error);
}
