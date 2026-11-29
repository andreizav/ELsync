const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * В Фазе 1 логина нет, а UI умеет запускать агента, меняющего код сервера.
 * Если web опубликован не на loopback — предупреждаем при каждом старте (§13.1).
 */
export function bindHostWarning(bindHost: string | undefined): string | null {
  const value = bindHost?.trim();
  if (!value || LOOPBACK.has(value)) return null;
  return (
    `ELSYNC_BIND_HOST=${value}: web-интерфейс доступен не только с 127.0.0.1, а логин в Фазе 1 выключен. ` +
    'Используйте Tailscale или SSH-туннель и верните ELSYNC_BIND_HOST=127.0.0.1.'
  );
}
