import { z } from 'zod';
import { defineElement } from '../../define-node.js';

/**
 * Контракт-заглушка (V3-15): входящие WhatsApp (Baileys) — Фаза 3. Манифест фиксирует
 * конфиг и вид данных, чтобы узел можно было разместить в графе; слушателя пока нет.
 */
export const whatsappBaileysTrigger = defineElement({
  key: 'whatsapp.baileys.trigger',
  version: '0.1.0',
  kind: 'SOURCE',
  name: { ru: 'WhatsApp (скоро)', en: 'WhatsApp (soon)' },
  description: {
    ru: 'Входящие сообщения WhatsApp через Baileys — контракт; слушатель появится в Фазе 3.',
    en: 'Incoming WhatsApp messages via Baileys — contract only; the listener arrives in Phase 3.',
  },
  inputKinds: [],
  outputKinds: ['text', 'image', 'audio', 'file'],
  activationModes: ['event'],
  config: z.strictObject({
    accountId: z.string().min(1).max(200).optional().describe('Аккаунт WhatsApp'),
    chatFilter: z.string().max(200).optional().describe('Фильтр чатов (id или подстрока)'),
  }),
});
