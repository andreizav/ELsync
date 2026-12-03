import type { SourceHandler } from '../../node-handler.js';

/** Заглушка Фазы 3: ручной проход ничего не перечисляет, слушателя событий нет. */
export function createEventStubTriggerHandler(): SourceHandler {
  return {
    // eslint-disable-next-line require-yield -- контракт-заглушка без источника событий
    async *enumerate(ctx) {
      ctx.log.info('Триггер-заглушка: слушатель канала появится в Фазе 3');
    },
  };
}
