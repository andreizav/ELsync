import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app/app.module.js';
import { bindHostWarning } from './app/bind-host.js';
import { configureApp } from './app/configure-app.js';
import { createLogger } from './logging/logger.js';
import { PinoNestLogger } from './logging/pino-nest-logger.js';

const rootLogger = createLogger();

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: new PinoNestLogger(rootLogger) });
  const logger = new Logger('Bootstrap');
  configureApp(app);
  app.enableShutdownHooks();

  // Вне контейнера слушаем только loopback; в docker HOST=0.0.0.0, а наружу порт
  // публикуется compose только на 127.0.0.1 (§13.1).
  const host = process.env['HOST'] ?? '127.0.0.1';
  const port = Number(process.env['PORT'] ?? 3000);
  await app.listen(port, host);
  logger.log(`elsync server listening on http://${host}:${port}`);

  const warning = bindHostWarning(process.env['ELSYNC_BIND_HOST']);
  if (warning) logger.warn(warning);
}

bootstrap().catch((error: unknown) => {
  // Через pino: SecretScrubber убирает из ошибки строки подключения и ключи.
  rootLogger.fatal(error instanceof Error ? error : { error }, 'сервер не запустился');
  process.exit(1);
});
