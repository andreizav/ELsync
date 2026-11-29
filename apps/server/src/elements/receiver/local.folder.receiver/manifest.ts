import { z } from 'zod';
import { FILE_KINDS, NameTemplateField, ServerPathField } from '../../config-fields.js';
import { defineElement } from '../../define-element.js';

export const localFolderReceiver = defineElement({
  key: 'local.folder.receiver',
  version: '1.0.0',
  kind: 'RECEIVER',
  name: { ru: 'Запись в папку на сервере', en: 'Write to server folder' },
  description: {
    ru: 'Атомарно записывает файлы в папку на сервере; запись отмечается в write-ledger.',
    en: 'Atomically writes files to a server folder; writes are recorded in the write-ledger.',
  },
  inputKinds: [...FILE_KINDS, 'text', 'json'],
  outputKinds: [],
  preserveIncomingKindDefault: true,
  config: z.strictObject({
    path: ServerPathField,
    nameTemplate: NameTemplateField.optional(),
  }),
});
