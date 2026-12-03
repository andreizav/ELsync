/**
 * Лёгкое ядро контракта пульта (V3-11a) без Zod: константы и чистые функции для начального
 * бандла web и устройств-пультов (`@elsync/shared/console-core`). Схемы — в `console.ts`.
 */
import type { ConsoleContext, ConsoleScreen } from './console.js';

/** Разделы настроек, которые пульт умеет показать экраном (вкладки страницы настроек). */
export const CONSOLE_SETTINGS_SECTIONS = [
  'providers',
  'models',
  'prices',
  'usage',
  'cli',
  'integrations',
  'additional',
  'language',
] as const;

export const PROJECT_CONSOLE_CONTEXT: ConsoleContext = {
  surface: 'overview',
  scopeType: 'PROJECT',
};

/**
 * Ключ треда контекста: у каждой области — своя «последняя переписка». Подраздел и сущность
 * в ключ не входят — внутри одной поверхности разговор продолжается.
 */
export function consoleContextKey(ctx: ConsoleContext): string {
  if (ctx.scopeType === 'NODE') return `node:${ctx.workflowId ?? ''}:${ctx.nodeId ?? ''}`;
  if (ctx.scopeType === 'WORKFLOW') return `workflow:${ctx.workflowId ?? ''}`;
  return `project:${ctx.surface}`;
}

/** Стабильный id вкладки: повторное открытие того же экрана активирует существующую вкладку. */
export function consoleScreenId(screen: ConsoleScreen): string {
  switch (screen.kind) {
    case 'chat':
      return 'chat';
    case 'node':
      return `node:${screen.workflowId}:${screen.nodeId}`;
    case 'settings':
      return `settings:${screen.section}`;
    case 'data':
      return screen.source.type === 'run_snapshot'
        ? `data:${screen.source.workflowRunId}:${screen.source.snapshotId}`
        : `data:${screen.title}`;
  }
}

/**
 * Модель пригодна для чата — эмбеддинги, STT/TTS и rerank-модели провайдеры отдают в общем
 * `/models`, но в выбор модели пульта они не попадают.
 */
const NON_CHAT_MODEL_RE =
  /(^|[-_./:])(text-)?(embed(ding)?s?|e5|bge|whisper|tts|rerank(er)?)([-_./:]|$)/i;
export function isChatCapableModelId(modelId: string): boolean {
  return !NON_CHAT_MODEL_RE.test(modelId);
}
