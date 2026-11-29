import { pino, type DestinationStream, type Level, type Logger, type LoggerOptions } from 'pino';
import { SecretScrubber } from '../security/secret-scrubber.js';
import { REDACTED } from '../secrets/secret-value.js';
import { requestContext } from './request-context.js';

/**
 * Пути pino `redact` (elsync-core §2): первая линия защиты. Частичные имена вида `*.secret*`
 * pino не поддерживает — их ловит `SecretScrubber` по именам полей.
 */
export const REDACT_PATHS = [
  'apiKey',
  '*.apiKey',
  'token',
  '*.token',
  'password',
  '*.password',
  'secret',
  '*.secret',
  'authorization',
  '*.authorization',
  'cookie',
  '*.cookie',
  'headers.authorization',
  'headers.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'res.headers["set-cookie"]',
];

const LEVELS = new Set<string>(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

export function logLevelFromEnv(env: NodeJS.ProcessEnv = process.env): Level | 'silent' {
  const level = env['LOG_LEVEL']?.trim().toLowerCase() ?? 'info';
  return (LEVELS.has(level) ? level : 'info') as Level | 'silent';
}

export interface CreateLoggerOptions {
  level?: Level | 'silent';
  /** По умолчанию stdout; тесты передают поток-накопитель. */
  destination?: DestinationStream;
  name?: string;
}

/**
 * Ошибку первым аргументом pino превращает в `{ err }` и берёт её message — повторяем это здесь,
 * но уже с очищенными message/stack.
 */
function scrubLogArgs(args: unknown[]): unknown[] {
  const [first, ...rest] = args;
  const scrubbedRest = rest.map((arg) => SecretScrubber.scrubValue(arg));
  if (first instanceof Error) {
    const message =
      scrubbedRest.length > 0 ? scrubbedRest : [SecretScrubber.scrubString(first.message)];
    return [{ err: SecretScrubber.scrubValue(first) }, ...message];
  }
  return [SecretScrubber.scrubValue(first), ...scrubbedRest];
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const config: LoggerOptions = {
    name: options.name ?? 'elsync-server',
    level: options.level ?? logLevelFromEnv(),
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    // Все аргументы проходят SecretScrubber до сериализации (в т.ч. строки сообщений).
    hooks: {
      logMethod(args, method) {
        method.apply(this, scrubLogArgs(args) as Parameters<typeof method>);
      },
    },
    // Поля запроса (requestId, tenantId, userId) — из AsyncLocalStorage.
    mixin() {
      return requestContext.getStore() ?? {};
    },
    formatters: {
      level: (label) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
  return options.destination ? pino(config, options.destination) : pino(config);
}
