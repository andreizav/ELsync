import type { DefinedElement } from './define-node.js';
import { flowIf } from './actions/flow.if.action/manifest.js';
import { flowMerge } from './actions/flow.merge.action/manifest.js';
import { imageGrayscale } from './actions/image.grayscale.action/manifest.js';
import { llmTransform } from './actions/llm.transform.action/manifest.js';
import { gdriveFolderReceiver } from './destinations/gdrive.folder.destination/manifest.js';
import { localFolderReceiver } from './destinations/local.folder.destination/manifest.js';
import { uiNotifyReceiver } from './destinations/ui.notify.delivery/manifest.js';
import { gdriveFolderSource } from './triggers/gdrive.folder.trigger/manifest.js';
import { localFolderSource } from './triggers/local.folder.trigger/manifest.js';

/**
 * Реестр встроенных элементов (§10.7). Агент добавляет сюда строку импорта своего элемента
 * (файл в path-allowlist). Обработчики (`handler.ts`) подключаются в T04–T06.
 */
export const BUILTIN_ELEMENTS: readonly DefinedElement[] = [
  localFolderSource,
  gdriveFolderSource,
  imageGrayscale,
  llmTransform,
  flowIf,
  flowMerge,
  localFolderReceiver,
  gdriveFolderReceiver,
  uiNotifyReceiver,
];

export * from './workflow-action.adapter.js';
