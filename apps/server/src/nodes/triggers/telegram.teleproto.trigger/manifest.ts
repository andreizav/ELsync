import { z } from 'zod';
import { defineElement } from '../../define-node.js';

/**
 * Контракт-заглушка (V3-15): входящие Telegram через `teleproto` (не GramJS) — Фаза 3.
 */
export const telegramTeleprotoTrigger = defineElement({
  key: 'telegram.teleproto.trigger',
  version: '0.1.0',
  kind: 'SOURCE',
  name: { ru: 'Telegram (скоро)', en: 'Telegram (soon)' },
  description: {
    ru: 'Входящие сообщения Telegram через teleproto — контракт; слушатель появится в Фазе 3.',
    en: 'Incoming Telegram messages via teleproto — contract only; the listener arrives in Phase 3.',
  },
  inputKinds: [],
  outputKinds: ['text', 'image', 'audio', 'file'],
  activationModes: ['event'],
  config: z.strictObject({
    accountId: z.string().min(1).max(200).optional().describe('Аккаунт Telegram'),
    chatFilter: z.string().max(200).optional().describe('Фильтр чатов (id или @username)'),
  }),
});
