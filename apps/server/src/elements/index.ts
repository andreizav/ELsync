import type { DefinedElement } from './define-element.js';
import { imageGrayscale } from './manipulator/image.grayscale/manifest.js';
import { llmTransform } from './manipulator/llm.transform/manifest.js';
import { gdriveFolderReceiver } from './receiver/gdrive.folder.receiver/manifest.js';
import { localFolderReceiver } from './receiver/local.folder.receiver/manifest.js';
import { uiNotifyReceiver } from './receiver/ui.notify.receiver/manifest.js';
import { gdriveFolderSource } from './source/gdrive.folder.source/manifest.js';
import { localFolderSource } from './source/local.folder.source/manifest.js';

/**
 * Реестр встроенных элементов (§10.7). Агент добавляет сюда строку импорта своего элемента
 * (файл в path-allowlist). Обработчики (`handler.ts`) подключаются в T04–T06.
 */
export const BUILTIN_ELEMENTS: readonly DefinedElement[] = [
  localFolderSource,
  gdriveFolderSource,
  imageGrayscale,
  llmTransform,
  localFolderReceiver,
  gdriveFolderReceiver,
  uiNotifyReceiver,
];

export * from './pipeline-manipulator.adapter.js';
