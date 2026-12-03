import type { IncomingMessage, ServerResponse } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { WEBHOOK_MAX_BODY_BYTES, WEBHOOK_PATH_PREFIX } from '@elsync/shared';

/** Запрос вебхука с сырым телом (HMAC считается по байтам, а не по разобранному JSON). */
export interface WebhookIncomingMessage extends IncomingMessage {
  rawBody?: Buffer;
  body?: unknown;
  /** Флаг express body-parser «тело уже прочитано» — встроенный парсер пропускает запрос. */
  _body?: boolean;
}

interface ExpressMiddlewareApp {
  use(handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void): void;
}

function tooLarge(res: ServerResponse): void {
  if (res.headersSent) return;
  res.statusCode = 413;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(
    JSON.stringify({
      code: 'WEBHOOK_BODY_TOO_LARGE',
      message: 'Тело вебхука больше 1 МБ',
      details: { limitBytes: WEBHOOK_MAX_BODY_BYTES },
    }),
  );
}

/**
 * Читает тело `/webhooks/*` целиком (≤ 1 МБ) в `req.rawBody` до встроенного парсера Nest:
 * подпись `X-Elsync-Signature` проверяется по сырым байтам. Больше лимита — `413`.
 */
export function createWebhookRawBodyMiddleware(
  limitBytes = WEBHOOK_MAX_BODY_BYTES,
): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const prefix = `${WEBHOOK_PATH_PREFIX}/`;
  return (incoming, res, next) => {
    const req = incoming as WebhookIncomingMessage;
    if (!(req.url ?? '').startsWith(prefix)) {
      next();
      return;
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    if (Number.isFinite(declared) && declared > limitBytes) {
      req.resume();
      tooLarge(res);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      size += chunk.byteLength;
      if (size > limitBytes) {
        aborted = true;
        tooLarge(res);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      req.rawBody = Buffer.concat(chunks);
      req.body = {};
      req._body = true;
      next();
    });
    req.on('error', () => {
      if (!aborted) {
        aborted = true;
        res.statusCode = 400;
        res.end();
      }
    });
  };
}

export function registerWebhookRawBodyMiddleware(app: INestApplication): void {
  const expressApp = app.getHttpAdapter().getInstance() as unknown as ExpressMiddlewareApp;
  expressApp.use(createWebhookRawBodyMiddleware());
}
