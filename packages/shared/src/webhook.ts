import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common.js';
import { RunStatusSchema } from './run.js';

/**
 * Вебхуки (V3-15, spec §5.1): `/webhooks/:namespace/:path` вне `/api/v1`, без сессии —
 * только токен `X-Elsync-Webhook-Token` (SHA-256 в `trigger_states.secret_hash`) или
 * подпись `X-Elsync-Signature: sha256=<hex>` (HMAC-SHA256 сырого тела).
 */
export const WEBHOOK_PATH_PREFIX = '/webhooks';
export const WEBHOOK_TOKEN_HEADER = 'x-elsync-webhook-token';
export const WEBHOOK_SIGNATURE_HEADER = 'x-elsync-signature';
export const WEBHOOK_IDEMPOTENCY_HEADER = 'idempotency-key';
/** Предел тела запроса (nginx `client_max_body_size 1m` — то же). */
export const WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;
/** `respond: on_finish` ждёт итог запуска не дольше (nginx `proxy_read_timeout 35s`). */
export const WEBHOOK_ON_FINISH_TIMEOUT_MS = 30_000;

/** 202: запуск поставлен; `duplicate` — повтор запроса с тем же ключом (запуск прежний). */
export const WebhookAcceptedResponseSchema = z.strictObject({
  workflowRunId: IdSchema.nullable(),
  duplicate: z.boolean().optional(),
});
export type WebhookAcceptedResponse = z.infer<typeof WebhookAcceptedResponseSchema>;

/** 200 (`respond: on_finish`): запуск завершился за отведённое время. */
export const WebhookFinishedResponseSchema = z.strictObject({
  workflowRunId: IdSchema,
  status: RunStatusSchema,
});
export type WebhookFinishedResponse = z.infer<typeof WebhookFinishedResponseSchema>;

/** Вебхук TRIGGER-узла для инспектора: адрес и наличие токена (сам токен не хранится). */
export const WebhookTriggerInfoSchema = z.strictObject({
  workflowId: IdSchema,
  nodeId: IdSchema,
  namespace: z.string().min(1),
  path: z.string().min(1),
  method: z.enum(['GET', 'POST']),
  url: z.string().min(1),
  hasToken: z.boolean(),
  respond: z.enum(['immediately', 'on_finish']),
  hmac: z.boolean(),
  published: z.boolean(),
});
export type WebhookTriggerInfo = z.infer<typeof WebhookTriggerInfoSchema>;

/** Выдача/ротация токена: значение показывается ОДИН раз. */
export const WebhookTokenResponseSchema = z.strictObject({
  nodeId: IdSchema,
  token: z.string().min(32),
  issuedAt: IsoDateTimeSchema,
  info: WebhookTriggerInfoSchema,
});
export type WebhookTokenResponse = z.infer<typeof WebhookTokenResponseSchema>;

/** Абсолютный URL вебхука относительно origin сервера (`http://127.0.0.1:3000`). */
export function webhookUrl(origin: string, namespace: string, path: string): string {
  const base = origin.replace(/\/+$/, '');
  return `${base}${WEBHOOK_PATH_PREFIX}/${encodeURIComponent(namespace)}/${path}`;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * curl для проверки вебхука. Токен — плейсхолдер `$ELSYNC_WEBHOOK_TOKEN`, если не передан:
 * значение токена в UI не хранится и в буфер обмена само не попадает.
 */
export function webhookCurl(
  info: Pick<WebhookTriggerInfo, 'url' | 'method'>,
  token?: string,
): string {
  const header =
    token !== undefined
      ? shellQuote(`X-Elsync-Webhook-Token: ${token}`)
      : '"X-Elsync-Webhook-Token: $ELSYNC_WEBHOOK_TOKEN"';
  const lines = [`curl -sS -X ${info.method} ${shellQuote(info.url)}`, `  -H ${header}`];
  if (info.method === 'POST') {
    lines.push(`  -H 'Content-Type: application/json'`, `  -d '{"hello":"elsync"}'`);
  }
  return lines.join(' \\\n');
}
