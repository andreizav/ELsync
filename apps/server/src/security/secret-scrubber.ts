import { REDACTED, SecretValue } from '../secrets/secret-value.js';

/**
 * Вторая линия защиты логов и аудита (§13.3) после pino `redact`: находит секреты по известным
 * форматам (префиксы ключей, JWT, `Bearer …`, пароль в URL, `KEY=value`) и по именам полей.
 * Первая линия — не логировать значения вовсе: секреты живут в `SecretValue`.
 */

const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED:private_key]',
  ],
  // Пароль в URL: postgresql://user:pass@host → postgresql://user:[REDACTED]@host
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+@/gi, `$1:${REDACTED}@`],
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[REDACTED:jwt]'],
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, '[REDACTED:anthropic_key]'],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, '[REDACTED:api_key]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[REDACTED:google_key]'],
  [/\bya29\.[0-9A-Za-z_-]{10,}/g, '[REDACTED:google_token]'],
  [/(^|[^0-9A-Za-z])1\/\/[0-9A-Za-z_-]{20,}/g, `$1[REDACTED:google_refresh_token]`],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, '[REDACTED:github_token]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[REDACTED:slack_token]'],
  [/\b\d{6,12}:[A-Za-z0-9_-]{30,}/g, '[REDACTED:telegram_token]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED:aws_key]'],
  // KEY=value, "apiKey":"value", password: value (в т.ч. ELSYNC_MASTER_KEY=…, ANTHROPIC_API_KEY=…).
  [
    /\b((?:[A-Za-z0-9]+[_-])*(?:api[_-]?key|master[_-]?key|secret[_-]?key|access[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|token))(["']?\s*[:=]\s*["']?)([^\s"'&,;]{4,})/gi,
    `$1$2${REDACTED}`,
  ],
];

/** Поля, значения которых не логируются никогда (сравнение без регистра, `_` и `-`). */
const SENSITIVE_KEY =
  /(?:apikey|token|password|passwd|passphrase|secret|authorization|cookie|privatekey|masterkey|accesskey|credentials?|ciphertext|authtag)$/;
/** Ссылки и метаданные секретов — не секреты, они нужны для отладки. */
const SAFE_KEYS = new Set([
  'secretid',
  'secretids',
  'secretref',
  'secretname',
  'refreshsecretid',
  'tokenusageid',
  'tokenhash',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (SAFE_KEYS.has(normalized)) return false;
  return (
    SENSITIVE_KEY.test(normalized) ||
    normalized.startsWith('secret') ||
    normalized.includes('password')
  );
}

function scrubString(value: string): string {
  let result = value;
  for (const [pattern, replacement] of PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

const MAX_DEPTH = 10;

/** Ошибка в виде, безопасном для логов: message/stack прогоняются через scrubber. */
function scrubError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const result: Record<string, unknown> = {
    type: error.name,
    message: scrubString(error.message),
  };
  if (error.stack) result['stack'] = scrubString(error.stack);
  for (const [key, field] of Object.entries(error)) {
    if (key === 'name' || key === 'message' || key === 'stack') continue;
    result[key] = isSensitiveKey(key) ? REDACTED : scrubInner(field, depth + 1, seen);
  }
  if (error.cause !== undefined) result['cause'] = scrubInner(error.cause, depth + 1, seen);
  return result;
}

function scrubInner(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return scrubString(value);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? `[${typeof value}]` : value;
  }
  if (value instanceof SecretValue) return REDACTED;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return `[binary ${value.byteLength} bytes]`;
  }
  if (value instanceof Date) return value;
  if (depth >= MAX_DEPTH) return '[Truncated]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  try {
    if (value instanceof Error) return scrubError(value, depth, seen);
    if (Array.isArray(value)) return value.map((item) => scrubInner(item, depth + 1, seen));
    if (value instanceof Map) {
      return scrubInner(Object.fromEntries(value), depth + 1, seen);
    }
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === 'function') {
      return scrubInner((toJSON as () => unknown).call(value), depth + 1, seen);
    }
    const result: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      result[key] =
        isSensitiveKey(key) && field !== null && field !== undefined && field !== ''
          ? REDACTED
          : scrubInner(field, depth + 1, seen);
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

/** Глубокая очистка значения: строки по шаблонам, поля по именам, `SecretValue` → `[REDACTED]`. */
function scrubValue(value: unknown): unknown {
  return scrubInner(value, 0, new WeakSet());
}

export const SecretScrubber = { scrubString, scrubValue, isSensitiveKey } as const;
