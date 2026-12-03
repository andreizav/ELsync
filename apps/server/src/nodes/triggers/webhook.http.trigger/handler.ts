import type { SourceHandler } from '../../node-handler.js';

/**
 * Items вебхука создаются при приёме запроса (`EventRunService`), поэтому полный проход
 * (ручной запуск) ничего не перечисляет.
 */
export function createWebhookHttpTriggerHandler(): SourceHandler {
  return {
    // eslint-disable-next-line require-yield -- событийный триггер: items приходят извне
    async *enumerate() {
      return;
    },
  };
}
