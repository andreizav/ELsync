/**
 * Превью-инстанс e2e: тот же AppModule в режиме ELSYNC_MODE=preview (env задаёт
 * PreviewInstanceManager основного сервера: PORT, PREVIEW_JOB_ID, BULLMQ_PREFIX …).
 * Исполняет DEMO-прогоны из очереди `preview:<jobId>` на фейковом Google Drive.
 */
import 'reflect-metadata';
import { createE2eApp } from './create-e2e-app.js';

const app = await createE2eApp('preview');
await app.listen(Number(process.env['PORT']), '127.0.0.1');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    setTimeout(() => process.exit(0), 5_000).unref();
    void app.close().finally(() => process.exit(0));
  });
}
