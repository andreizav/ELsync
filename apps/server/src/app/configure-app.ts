import type { INestApplication } from '@nestjs/common';
import { API_PREFIX } from '@elsync/shared';

/** Общая настройка приложения — используется и в main.ts, и в тестах. */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix(API_PREFIX);
  return app;
}
