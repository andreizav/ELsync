import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app/app.module.js';
import { bindHostWarning } from './app/bind-host.js';
import { configureApp } from './app/configure-app.js';
import { ProcessHeartbeatService } from './app/process-heartbeat.service.js';
import { resolveProcessRole } from './app/process-role.js';
import { consumedQueues } from './app/queue-topology.js';
import { requireEnv } from './common/elsync-error.js';
import { startWorkerHealthServer } from './app/worker-health-server.js';
import { createLogger } from './logging/logger.js';
import { PinoNestLogger } from './logging/pino-nest-logger.js';

const rootLogger = createLogger();

/** Код выхода «перезапусти меня» после публикации (entrypoint/compose, §15.1). */
const RESTART_EXIT_CODE = 75;
const BUILT_COMMIT_CHECK_MS = 10_000;

async function bootstrapMain(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: new PinoNestLogger(rootLogger) });
  const logger = new Logger('Bootstrap');
  configureApp(app);
  app.enableShutdownHooks();

  // Вне контейнера слушаем только loopback; в docker HOST=0.0.0.0, а наружу порт
  // публикуется compose только на 127.0.0.1 (§13.1).
  const host = process.env['HOST'] ?? '127.0.0.1';
  const port = Number(process.env['PORT'] ?? 3000);
  await app.listen(port, host);
  const role = resolveProcessRole();
  logger.log(
    `elsync server [role=${role}] listening on http://${host}:${port}; очереди: ${consumedQueues(role).join(', ')}`,
  );

  const warning = bindHostWarning(process.env['ELSYNC_BIND_HOST']);
  if (warning) logger.warn(warning);
}

/**
 * Роль `worker` (§2.1, V3-12): без HTTP/WS и слушателей триггеров — только потребители очередей,
 * heartbeat в Redis и loopback `/healthz`. Shutdown hooks дают graceful-остановку (≤ 60 с).
 */
async function bootstrapWorker(): Promise<void> {
  // Без Redis воркеру нечего потреблять — падаем сразу, а не «живём» вхолостую.
  requireEnv('REDIS_URL');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: new PinoNestLogger(rootLogger),
  });
  const logger = new Logger('Bootstrap');
  app.enableShutdownHooks();
  await app.init();

  const heartbeat = app.get(ProcessHeartbeatService);
  const port = Number(process.env['ELSYNC_WORKER_HEALTH_PORT'] ?? 3001);
  const healthServer = await startWorkerHealthServer(port, () => {
    const beat = heartbeat.current();
    return { ok: heartbeat.isAlive(), role: beat.role, busy: beat.busy };
  });
  logger.log(
    `elsync worker запущен (pid ${process.pid}), /healthz на 127.0.0.1:${port}; очереди: ${consumedQueues('worker').join(', ')}`,
  );

  // После публикации (main выходит с кодом 75 и пересобирается) воркер тоже перезапускается.
  const startedCommit = process.env['ELSYNC_GIT_COMMIT']?.trim();
  const repoDir = process.env['ELSYNC_REPO_DIR']?.trim();
  if (startedCommit && repoDir) {
    const marker = join(repoDir, '.elsync', 'built-commit');
    const timer = setInterval(() => {
      let built: string;
      try {
        built = readFileSync(marker, 'utf8').trim();
      } catch {
        return;
      }
      if (built && built !== startedCommit) {
        clearInterval(timer);
        logger.log(`собран новый коммит ${built.slice(0, 12)} — graceful-перезапуск воркера`);
        healthServer.close();
        void app.close().finally(() => process.exit(RESTART_EXIT_CODE));
      }
    }, BUILT_COMMIT_CHECK_MS);
    timer.unref();
  }
  // Shutdown hooks закрывают Nest-контекст; loopback-сервер не должен держать процесс.
  healthServer.unref();
}

async function bootstrap(): Promise<void> {
  if (resolveProcessRole() === 'worker') {
    await bootstrapWorker();
  } else {
    await bootstrapMain();
  }
}

bootstrap().catch((error: unknown) => {
  // Через pino: SecretScrubber убирает из ошибки строки подключения и ключи.
  rootLogger.fatal(error instanceof Error ? error : { error }, 'сервер не запустился');
  process.exit(1);
});
