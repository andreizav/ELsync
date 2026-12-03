import type { SourceHandler } from '../../node-handler.js';

/** Items команды создаются в `ChatService` при приёме сообщения — проход ничего не перечисляет. */
export function createChatCommandTriggerHandler(): SourceHandler {
  return {
    // eslint-disable-next-line require-yield -- событийный триггер: items приходят извне
    async *enumerate() {
      return;
    },
  };
}
