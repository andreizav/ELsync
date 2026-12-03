import { z } from 'zod';
import { defineElement } from '../../define-node.js';

/** Ссылка на секрет tenant (`secret://<id>`): HMAC-ключ вебхука хранится зашифрованным. */
export const SecretRefSchema = z
  .string()
  .regex(/^secret:\/\/[A-Za-z0-9._:-]{1,128}$/, 'ссылка вида secret://<id>');

/**
 * Вебхук (V3-15, spec §5.1): `POST|GET /webhooks/:namespace/:path` с токеном
 * `X-Elsync-Webhook-Token` (в БД — только SHA-256) или подписью `X-Elsync-Signature`
 * (HMAC-SHA256 сырого тела ключом `hmacSecret`). Тело ≤ 1 МБ, данные помечаются внешними.
 */
export const webhookHttpTrigger = defineElement({
  key: 'webhook.http.trigger',
  version: '1.0.0',
  kind: 'SOURCE',
  name: { ru: 'Вебхук (HTTP)', en: 'Webhook (HTTP)' },
  description: {
    ru: 'Запуск сценария HTTP-запросом: 202 с id запуска или ответ по завершении (до 30 с).',
    en: 'Starts the workflow from an HTTP request: 202 with the run id or a reply on finish (≤ 30 s).',
  },
  inputKinds: [],
  outputKinds: ['json'],
  activationModes: ['webhook'],
  config: z.strictObject({
    respond: z
      .enum(['immediately', 'on_finish'])
      .default('immediately')
      .describe('immediately — 202 сразу; on_finish — 200 по завершении запуска (≤ 30 с)'),
    hmacSecret: SecretRefSchema.optional().describe(
      'Секрет HMAC-SHA256 для X-Elsync-Signature (вместо токена)',
    ),
  }),
});
