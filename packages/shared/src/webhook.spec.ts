import { describe, expect, it } from 'vitest';
import { WebhookTriggerInfoSchema, webhookCurl, webhookUrl } from './webhook.js';

describe('webhook (V3-15)', () => {
  it('URL вне /api/v1: /webhooks/:namespace/:path', () => {
    expect(webhookUrl('http://127.0.0.1:3000/', 'default', 'photos/in')).toBe(
      'http://127.0.0.1:3000/webhooks/default/photos/in',
    );
  });

  it('curl: токен-плейсхолдер по умолчанию, тело JSON только для POST, кавычки экранируются', () => {
    const post = webhookCurl({ url: "http://h/webhooks/default/a'b", method: 'POST' });
    expect(post).toContain('"X-Elsync-Webhook-Token: $ELSYNC_WEBHOOK_TOKEN"');
    expect(post).toContain("'http://h/webhooks/default/a'\\''b'");
    expect(post).toContain(`-d '{"hello":"elsync"}'`);
    const get = webhookCurl({ url: 'http://h/webhooks/default/x', method: 'GET' }, 'tok');
    expect(get).toContain("-H 'X-Elsync-Webhook-Token: tok'");
    expect(get).not.toContain('-d ');
  });

  it('инфо вебхука не содержит токена', () => {
    const info = WebhookTriggerInfoSchema.parse({
      workflowId: '018f0000-0000-7000-8000-000000000001',
      nodeId: '018f0000-0000-7000-8000-000000000002',
      namespace: 'default',
      path: 'x',
      method: 'POST',
      url: 'http://h/webhooks/default/x',
      hasToken: true,
      respond: 'immediately',
      hmac: false,
      published: true,
    });
    expect(Object.keys(info)).not.toContain('token');
  });
});
