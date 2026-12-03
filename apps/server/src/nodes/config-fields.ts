import { AccountIdSchema } from '@elsync/shared';
import { z } from 'zod';

/** Общие поля настроек встроенных элементов. */

/** Абсолютный путь на сервере; попадание в `ELSYNC_FS_ROOTS` проверяет элемент (T05). */
export const ServerPathField = z
  .string()
  .min(1)
  .regex(/^\//, 'абсолютный путь')
  .describe('Папка на сервере в пределах ELSYNC_FS_ROOTS');

/** Аккаунт Google вида `google:<email>` (OAuthConnection). */
export const GoogleAccountField = AccountIdSchema.regex(
  /^google:/,
  'аккаунт вида google:<email>',
).describe('Подключённый аккаунт Google');

/** id папки Drive (выбирается в Google Picker). */
export const DriveFolderField = z.string().min(1).describe('Папка Google Drive');

/** Шаблон имени результата: `{name}` — имя без расширения, `{ext}` — расширение с точкой. */
export const NameTemplateField = z
  .string()
  .min(1)
  .max(255)
  .describe('Шаблон имени файла: {name}, {ext}');

/** Виды payload с бинарным содержимым. */
export const FILE_KINDS = ['file', 'image', 'audio', 'video'] as const;
