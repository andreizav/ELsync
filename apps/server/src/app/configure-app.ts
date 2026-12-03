import type { INestApplication } from '@nestjs/common';
import { API_PREFIX } from '@elsync/shared';
import { PreviewProxyService } from '../preview/preview-proxy.service.js';
import { registerPreviewStaticMiddleware } from '../preview/preview-static.js';
import { registerWebhookRawBodyMiddleware } from '../triggers/webhook-raw-body.js';

/** Общая настройка приложения — используется и в main.ts, и в тестах. */
export function configureApp(app: INestApplication): INestApplication {
  // Вебхуки (V3-15) живут вне /api/v1: внешние системы ходят на /webhooks/:namespace/:path
  app.setGlobalPrefix(API_PREFIX, { exclude: ['webhooks/{*path}'] });
  registerWebhookRawBodyMiddleware(app);
  registerPreviewStaticMiddleware(app);

  let previewProxy: PreviewProxyService | undefined;
  try {
    previewProxy = app.get(PreviewProxyService, { strict: false });
  } catch {
    previewProxy = undefined;
  }
  previewProxy?.attach(app);

  return app;
}
