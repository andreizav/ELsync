/** Сообщение ошибки REST `{ error: { message } }` или исключения. */
export function apiErrorMessage(error: unknown): string {
  const body = (error as { error?: { error?: { message?: unknown } } } | null)?.error?.error;
  if (typeof body?.message === 'string') return body.message;
  return error instanceof Error ? error.message : String(error);
}
