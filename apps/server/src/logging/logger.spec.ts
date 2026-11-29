import { Writable } from 'node:stream';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { SecretValue } from '../secrets/secret-value.js';
import { createLogger } from './logger.js';
import { PinoNestLogger } from './pino-nest-logger.js';
import { requestContext } from './request-context.js';

/** Поток-накопитель: всё, что pino реально записал бы в stdout. */
function capture(): {
  stream: Writable;
  text: () => string;
  lines: () => Record<string, unknown>[];
} {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  const text = (): string => chunks.join('');
  return {
    stream,
    text,
    lines: () =>
      text()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

const SECRET = 'plain-secret-value-без-префикса';
const ANTHROPIC = 'sk-ant-api03-LogLeakCheck0123456789';

describe('pino + redact + SecretScrubber', () => {
  afterEach(() => {
    Logger.overrideLogger(false);
  });

  it('значения секретов не попадают в вывод ни в каком виде', () => {
    const out = capture();
    const logger = createLogger({ level: 'trace', destination: out.stream });

    logger.info({ provider: { name: 'A', apiKey: SECRET } }, 'создан провайдер');
    logger.debug({ req: { headers: { authorization: `Bearer ${ANTHROPIC}`, cookie: SECRET } } });
    logger.info({ value: new SecretValue(SECRET) }, 'значение');
    logger.warn(`ключ ${ANTHROPIC} отклонён`);
    logger.error(new Error(`provider rejected ${ANTHROPIC}`));
    logger.error({ err: new Error(`db postgresql://u:${SECRET}@h/db`) }, 'ошибка');
    logger.info({ body: { clientSecret: SECRET, settings: [{ secretToken: SECRET }] } });

    const text = out.text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('LogLeakCheck');
    expect(text).toContain('[REDACTED]');
    expect(out.lines()).toHaveLength(7);
  });

  it('Logger NestJS через PinoNestLogger тоже очищается и хранит контекст', () => {
    const out = capture();
    Logger.overrideLogger(
      new PinoNestLogger(createLogger({ level: 'trace', destination: out.stream })),
    );
    const logger = new Logger('ProvidersService');

    logger.log({ apiKey: SECRET, name: 'A' });
    logger.warn(`Bearer ${ANTHROPIC}`);
    logger.error(`ошибка с ${ANTHROPIC}`, new Error('x').stack);

    expect(out.text()).not.toContain(SECRET);
    expect(out.text()).not.toContain('LogLeakCheck');
    const lines = out.lines();
    expect(lines.map((line) => line['context'])).toEqual([
      'ProvidersService',
      'ProvidersService',
      'ProvidersService',
    ]);
    expect(lines.map((line) => line['level'])).toEqual(['info', 'warn', 'error']);
  });

  it('внутри запроса строки получают requestId/tenantId/userId', () => {
    const out = capture();
    const logger = createLogger({ destination: out.stream });
    requestContext.run({ requestId: 'r-1', tenantId: 'local', userId: 'u-1' }, () => {
      logger.info('внутри запроса');
    });
    expect(out.lines()[0]).toMatchObject({ requestId: 'r-1', tenantId: 'local', userId: 'u-1' });
  });
});
