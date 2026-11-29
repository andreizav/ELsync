import { PayloadKindSchema } from '@elsync/shared';
import { z } from 'zod';
import { defineElement } from '../../define-element.js';

export const uiNotifyReceiver = defineElement({
  key: 'ui.notify.receiver',
  version: '1.0.0',
  kind: 'RECEIVER',
  name: { ru: 'Уведомление в интерфейсе', en: 'UI notification' },
  description: {
    ru: 'Показывает карточку в интерфейсе (для тестов и алертов).',
    en: 'Shows a card in the UI (for tests and alerts).',
  },
  inputKinds: [...PayloadKindSchema.options],
  outputKinds: [],
  config: z.strictObject({
    title: z.string().min(1).max(200).optional().describe('Заголовок карточки'),
  }),
});
