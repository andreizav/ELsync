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

/**
 * V3-11b: окно контекста модели для индикатора композера. Точное значение приходит от провайдера
 * (`ProviderModelInfo.contextWindow`, напр. LM Studio `max_context_length`); иначе — консервативная
 * оценка по семейству модели. Это подсказка UI, а не лимит: обрезку делает Sliding Window сервера.
 */
const CONTEXT_WINDOW_RULES: readonly (readonly [RegExp, number])[] = [
  [/gemini/i, 1_000_000],
  [/claude|anthropic|opus|sonnet|haiku|fable/i, 200_000],
  [/gpt-4\.1|gpt-5|o[134](-|$)/i, 400_000],
  [/gpt-4o|gpt-4-turbo/i, 128_000],
  [/qwen(2\.5|3)|llama-?3\.[123]|hermes-?[34]|mistral-(large|nemo)|deepseek/i, 131_072],
];
export const DEFAULT_CONTEXT_WINDOW = 32_768;

export function contextWindowFor(modelId: string, reported?: number | null): number {
  if (reported !== undefined && reported !== null && reported > 0) return reported;
  for (const [re, size] of CONTEXT_WINDOW_RULES) if (re.test(modelId)) return size;
  return DEFAULT_CONTEXT_WINDOW;
}

/** Грубая оценка токенов (≈ 4 символа на токен для латиницы, ≈ 2.5 — для кириллицы/CJK). */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (const ch of text) {
    if ((ch.codePointAt(0) ?? 0) < 0x80) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4 + other / 2.5);
}
