import { z } from 'zod';
import { LocalizedTextSchema } from './common.js';

/**
 * Порты и режимы активации узлов (V3-14): общий модуль для `node.ts` (NodeManifest V3) и
 * `element.ts` (манифест встроенных узлов V2-формы), без циклического импорта.
 */

/** Порт узла: `main` по умолчанию; `true/false` у If, `0/1…` у Merge. */
export const NodePortSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9_]+$/, 'имя порта: [a-z0-9_]'),
  label: LocalizedTextSchema,
});
export type NodePort = z.infer<typeof NodePortSchema>;

export const MAIN_PORT = 'main';
export const MAIN_PORT_DEF: NodePort = { name: MAIN_PORT, label: { ru: 'Основной', en: 'Main' } };

/** Режимы активации TRIGGER (`TriggerActivation.mode`, spec §3.4). */
export const TriggerActivationModeSchema = z.enum([
  'manual',
  'watch',
  'poll',
  'schedule',
  'webhook',
  'chat_command',
  'event',
]);
export type TriggerActivationMode = z.infer<typeof TriggerActivationModeSchema>;
