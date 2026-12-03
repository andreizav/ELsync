import { z } from 'zod';

/** Идентификатор tenant. В Фазе 1 единственный tenant — `local` (не UUID). */
export const TenantIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'tenantId: строчные латинские буквы, цифры, «_» и «-»');
export type TenantId = z.infer<typeof TenantIdSchema>;

/**
 * UUID: суррогатные ключи БД, `runId`, `payloadId` и `nodeKey` (`GraphNode.id`, uuid v7).
 * Версию UUID не проверяем: строки БД получают v4 из `@default(uuid())`.
 */
export const IdSchema = z.uuid();

/** ISO-8601 с часовым поясом (`2026-11-29T10:00:00.000Z`). */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });

/** Namespace — область изоляции внутри tenant (дедуп, Qdrant). По умолчанию `routine:<routineId>`. */
export const NamespaceSchema = z.string().min(1).max(200);

/**
 * Namespace рутины по умолчанию (§1, §3.1).
 * @deprecated V2 — используйте `workflowNamespace` (V3, снимается в V3-28).
 */
export function routineNamespace(routineId: string): string {
  return `routine:${routineId}`;
}

/** semver 2.0.0 (`1.0.0`, `1.2.3-beta.1+build.5`). */
export const SemverSchema = z
  .string()
  .regex(
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/,
    'ожидается semver, например 1.0.0',
  );

/** Ключ элемента каталога: `gdrive.folder.source`, `image.grayscale` (минимум два сегмента). */
export const ElementKeySchema = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/, 'ключ элемента вида image.grayscale');

/** Текст на двух языках UI (`ru` — по умолчанию). */
export const LocalizedTextSchema = z.strictObject({
  ru: z.string().min(1),
  en: z.string().min(1),
});
export type LocalizedText = z.infer<typeof LocalizedTextSchema>;

/** JSON Schema (генерируется из Zod через `z.toJSONSchema`) — по ней UI строит форму. */
export const JsonSchemaSchema = z.record(z.string(), z.unknown());
export type JsonSchema = z.infer<typeof JsonSchemaSchema>;

export const TriggerTypeSchema = z.enum([
  'MANUAL',
  'CRON',
  'CALENDAR',
  'FILE_WATCH',
  'DRIVE_CHANGES',
  'EVENT',
]);
export type TriggerType = z.infer<typeof TriggerTypeSchema>;

/**
 * Тип триггера V3 (enum БД `trigger_type` после 🔒 V3-05, spec §8.1): `CRON → SCHEDULE`,
 * + `WEBHOOK`, `CHAT_COMMAND`; `CALENDAR` — до V3-28.
 */
export const TriggerTypeV3Schema = z.enum([
  'MANUAL',
  'SCHEDULE',
  'CALENDAR',
  'FILE_WATCH',
  'DRIVE_CHANGES',
  'WEBHOOK',
  'CHAT_COMMAND',
  'EVENT',
]);
export type TriggerTypeV3 = z.infer<typeof TriggerTypeV3Schema>;

export function triggerTypeToV3(type: TriggerType): TriggerTypeV3 {
  return type === 'CRON' ? 'SCHEDULE' : type;
}

/** V3 → V2 для API до V3-13: `SCHEDULE → CRON`; `WEBHOOK`/`CHAT_COMMAND` в V2 нет — `EVENT`. */
export function triggerTypeFromV3(type: TriggerTypeV3): TriggerType {
  if (type === 'SCHEDULE') return 'CRON';
  if (type === 'WEBHOOK' || type === 'CHAT_COMMAND') return 'EVENT';
  return type;
}
