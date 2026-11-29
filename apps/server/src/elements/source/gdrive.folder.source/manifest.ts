import { z } from 'zod';
import { DriveFolderField, FILE_KINDS, GoogleAccountField } from '../../config-fields.js';
import { defineElement } from '../../define-element.js';

export const gdriveFolderSource = defineElement({
  key: 'gdrive.folder.source',
  version: '1.0.0',
  kind: 'SOURCE',
  name: { ru: 'Папка Google Drive', en: 'Google Drive folder' },
  description: {
    ru: 'Файлы из папки Google Drive (выбор через Picker); реактивный режим — опрос changes.',
    en: 'Files from a Google Drive folder (chosen in Picker); reactive mode polls changes.',
  },
  inputKinds: [],
  outputKinds: [...FILE_KINDS],
  supportsWatch: true,
  requiredSecrets: ['google.oauth.clientSecret'],
  config: z.strictObject({
    accountId: GoogleAccountField,
    folderId: DriveFolderField,
    pollSec: z.int().min(15).max(86_400).optional().describe('Период опроса изменений, с'),
  }),
});
