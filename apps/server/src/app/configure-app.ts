import type { INestApplication } from '@nestjs/common';
import { API_PREFIX } from '@elsync/shared';
import { PreviewProxyService } from '../preview/preview-proxy.service.js';
import { registerPreviewStaticMiddleware } from '../preview/preview-static.js';

/** Общая настройка приложения — используется и в main.ts, и в тестах. */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix(API_PREFIX);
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
