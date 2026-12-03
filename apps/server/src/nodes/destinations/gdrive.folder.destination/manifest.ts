import { z } from 'zod';
import {
  DriveFolderField,
  FILE_KINDS,
  GoogleAccountField,
  NameTemplateField,
} from '../../config-fields.js';
import { defineElement } from '../../define-node.js';

export const gdriveFolderReceiver = defineElement({
  key: 'gdrive.folder.destination',
  version: '1.0.0',
  kind: 'RECEIVER',
  name: { ru: 'Загрузка в Google Drive', en: 'Upload to Google Drive' },
  description: {
    ru: 'Загружает файлы в папку Drive с меткой appProperties.elsyncRunId; запись отмечается в write-ledger.',
    en: 'Uploads files to a Drive folder tagged with appProperties.elsyncRunId; recorded in the write-ledger.',
  },
  inputKinds: [...FILE_KINDS],
  outputKinds: [],
  preserveIncomingKindDefault: true,
  requiredSecrets: ['google.oauth.clientSecret'],
  config: z.strictObject({
    accountId: GoogleAccountField,
    folderId: DriveFolderField,
    nameTemplate: NameTemplateField.optional(),
  }),
});
