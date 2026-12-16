import { ModelRefSchema } from '@elsync/shared';
import { z } from 'zod';
import { defineElement } from '../../define-node.js';

export const textTranslate = defineElement({
  key: 'text.translate.action',
  version: '1.0.0',
  kind: 'MANIPULATOR',
  name: { ru: 'Перевод сообщений (WA/TG)', en: 'Message translation (WA/TG)' },
  description: {
    ru: 'Переводит входящие сообщения с сохранением метаданных (source, chatId, sender, timestamp, modelUsed) и поддержкой Primary → Fallback.',
    en: 'Translates incoming messages preserving metadata (source, chatId, sender, timestamp, modelUsed) with Primary → Fallback failover.',
  },
  inputKinds: ['text', 'json'],
  outputKinds: ['json'],
  exposure: { api: true, mcp: true },
  config: z.strictObject({
    targetLang: z.string().min(2).max(32).default('ru').describe('Целевой язык перевода'),
    sourceLang: z.string().min(2).max(32).default('auto').optional().describe('Исходный язык'),
    allowedChatIds: z
      .array(z.string().min(1))
      .optional()
      .describe('Разрешённые chatId (если задано — остальные отклоняются)'),
    preserveFormatting: z.boolean().default(true).optional().describe('Сохранять разметку'),
    primaryModel: ModelRefSchema.optional().describe('Основная модель шага (Primary Model)'),
    fallbackModels: z
      .array(ModelRefSchema)
      .optional()
      .describe('Резервная цепочка моделей (Fallback Models)'),
  }),
});
