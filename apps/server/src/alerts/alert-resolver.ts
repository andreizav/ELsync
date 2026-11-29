import { AlertAiDecisionSchema, type AlertAiDecision } from '@elsync/shared';
import type { LlmMessage } from '../elements/element-handler.js';
import { EXTERNAL_DATA_SYSTEM_INSTRUCTION, wrapExternalData } from '../security/external-data.js';

/** JSON Schema ответа резолвера (Structured Outputs), зеркало `AlertAiDecisionSchema`. */
export const ALERT_DECISION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['retry', 'skip_step', 'abort_run'] },
    patchConfig: { type: 'object', additionalProperties: true },
    note: { type: 'string' },
  },
  required: ['action'],
  additionalProperties: false,
} as const;

export interface AlertResolverContext {
  alertId: string;
  title: string;
  message: string;
  elementKey: string;
  deviceId: string | null;
  accountId: string | null;
  nodeConfig: unknown;
  error: unknown;
  inputSnapshot: unknown;
  replyText: string;
}

/**
 * Промпт резолвера: всё, что пришло извне (ответ пользователя, ошибка, вход шага, config),
 * — только внутри `<external_data>`; инструкции даёт исключительно системный промпт (§13).
 */
export function buildAlertResolverMessages(ctx: AlertResolverContext): LlmMessage[] {
  const json = (value: unknown): string => JSON.stringify(value ?? null, null, 2);
  const system = [
    'Ты — резолвер алертов движка рутин elsync. Шаг рутины упал; пользователь ответил текстом.',
    'Выбери ровно одно действие:',
    '- retry — повторить упавший шаг (при необходимости с patchConfig — частичной правкой config узла);',
    '- skip_step — пропустить шаг для этого элемента;',
    '- abort_run — прервать весь запуск.',
    'patchConfig указывай, только если пользователь явно просит изменить настройку узла, и только',
    'ключами, которые уже есть в config узла. Если намерение неясно — retry без patchConfig.',
    'В note кратко поясни решение по-русски.',
    EXTERNAL_DATA_SYSTEM_INSTRUCTION,
    'Ответ — строго JSON по схеме.',
  ].join('\n');
  const user = [
    `Элемент: ${ctx.elementKey}. Устройство: ${ctx.deviceId ?? '—'}. Аккаунт: ${ctx.accountId ?? '—'}.`,
    wrapExternalData({ source: 'alert', id: ctx.alertId, content: `${ctx.title}\n${ctx.message}` }),
    wrapExternalData({ source: 'step_error', id: ctx.alertId, content: json(ctx.error) }),
    wrapExternalData({ source: 'node_config', id: ctx.alertId, content: json(ctx.nodeConfig) }),
    wrapExternalData({
      source: 'step_input',
      id: ctx.alertId,
      content: json(ctx.inputSnapshot),
      maxChars: 8000,
    }),
    wrapExternalData({ source: 'user_reply', id: ctx.alertId, content: ctx.replyText }),
  ].join('\n\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** Ответ модели → решение; невалидный ответ — `null` (алерт остаётся открытым для кнопок). */
export function parseAlertDecision(data: unknown, text: string): AlertAiDecision | null {
  const candidates: unknown[] = [data];
  try {
    candidates.push(JSON.parse(text));
  } catch {
    // текст не JSON — остаётся только data
  }
  for (const candidate of candidates) {
    const parsed = AlertAiDecisionSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return null;
}
