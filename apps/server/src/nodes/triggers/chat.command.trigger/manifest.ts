import { z } from 'zod';
import { defineElement } from '../../define-node.js';

/**
 * Команда чата (V3-15): сообщение `/cmd args` в пульте запускает опубликованный сценарий с
 * `activation.command`; item `{ command, args, threadId }`, в чат — карточка запуска.
 */
export const chatCommandTrigger = defineElement({
  key: 'chat.command.trigger',
  version: '1.0.0',
  kind: 'SOURCE',
  name: { ru: 'Команда чата', en: 'Chat command' },
  description: {
    ru: 'Запуск сценария командой вида /photos-bw в пульте; аргументы — во входных данных.',
    en: 'Starts the workflow with a /photos-bw style command in the console; args go to the input.',
  },
  inputKinds: [],
  outputKinds: ['json'],
  activationModes: ['chat_command'],
  config: z.strictObject({}),
});
