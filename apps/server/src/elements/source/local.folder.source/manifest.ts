import { z } from 'zod';
import { FILE_KINDS, ServerPathField } from '../../config-fields.js';
import { defineElement } from '../../define-element.js';

export const localFolderSource = defineElement({
  key: 'local.folder.source',
  version: '1.0.0',
  kind: 'SOURCE',
  name: { ru: 'Папка на сервере', en: 'Server folder' },
  description: {
    ru: 'Файлы из папки на сервере (в пределах ELSYNC_FS_ROOTS); реактивный режим — Chokidar.',
    en: 'Files from a server folder (within ELSYNC_FS_ROOTS); reactive mode via Chokidar.',
  },
  inputKinds: [],
  outputKinds: [...FILE_KINDS],
  supportsWatch: true,
  config: z.strictObject({
    path: ServerPathField,
    glob: z.string().min(1).optional().describe('Маска файлов, например **/*.jpg'),
    debounceMs: z.int().min(0).max(600_000).optional().describe('Окно накопления событий, мс'),
    transferMode: z
      .enum(['COPY', 'MOVE_TO_CLOUD'])
      .optional()
      .describe(
        'COPY — оригинал остаётся; MOVE_TO_CLOUD — удаляется только после сверки SHA-256 копии во всех приёмниках',
      ),
  }),
});
