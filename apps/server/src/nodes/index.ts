import type { DefinedElement } from './define-node.js';
import { codeQuickJs } from './actions/code.quickjs.action/manifest.js';
import { flowIf } from './actions/flow.if.action/manifest.js';
import { flowMerge } from './actions/flow.merge.action/manifest.js';
import { imageGrayscale } from './actions/image.grayscale.action/manifest.js';
import { llmTransform } from './actions/llm.transform.action/manifest.js';
import { textTranslate } from './actions/text.translate.action/manifest.js';
import { gdriveFolderReceiver } from './destinations/gdrive.folder.destination/manifest.js';
import { localFolderReceiver } from './destinations/local.folder.destination/manifest.js';
import { uiNotifyReceiver } from './destinations/ui.notify.delivery/manifest.js';
import { gdriveFolderSource } from './triggers/gdrive.folder.trigger/manifest.js';
import { localFolderSource } from './triggers/local.folder.trigger/manifest.js';
import { chatCommandTrigger } from './triggers/chat.command.trigger/manifest.js';
import { scheduleCronTrigger } from './triggers/schedule.cron.trigger/manifest.js';
import { telegramTeleprotoTrigger } from './triggers/telegram.teleproto.trigger/manifest.js';
import { webhookHttpTrigger } from './triggers/webhook.http.trigger/manifest.js';
import { whatsappBaileysTrigger } from './triggers/whatsapp.baileys.trigger/manifest.js';

/**
 * Реестр встроенных элементов (§10.7). Агент добавляет сюда строку импорта своего элемента
 * (файл в path-allowlist). Обработчики (`handler.ts`) подключаются в T04–T06.
 */
export const BUILTIN_ELEMENTS: readonly DefinedElement[] = [
  localFolderSource,
  gdriveFolderSource,
  webhookHttpTrigger,
  scheduleCronTrigger,
  chatCommandTrigger,
  whatsappBaileysTrigger,
  telegramTeleprotoTrigger,
  imageGrayscale,
  llmTransform,
  textTranslate,
  flowIf,
  flowMerge,
  codeQuickJs,
  localFolderReceiver,
  gdriveFolderReceiver,
  uiNotifyReceiver,
];

export * from './workflow-action.adapter.js';
