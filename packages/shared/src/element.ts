import { z } from 'zod';
import { ElementKeySchema, JsonSchemaSchema, LocalizedTextSchema, SemverSchema } from './common.js';
import { PayloadKindSchema, type PayloadKind } from './payload.js';
import { SettingKeySchema } from './settings.js';

export const ElementKindSchema = z.enum(['SOURCE', 'MANIPULATOR', 'RECEIVER']);
export type ElementKind = z.infer<typeof ElementKindSchema>;

export const LifecycleStatusSchema = z.enum(['DRAFT', 'DEMO', 'PUBLISHED', 'ARCHIVED']);
export type LifecycleStatus = z.infer<typeof LifecycleStatusSchema>;

/**
 * Манифест элемента каталога (§3.2). Рантайм-интерфейсы обработчиков (`ElementContext`,
 * `SourceHandler` …) зависят от Node (Buffer, потоки, AbortSignal) и живут в
 * `apps/server/src/elements/element-handler.ts` — этот пакет общий с браузером.
 */
export const ElementManifestSchema = z
  .strictObject({
    key: ElementKeySchema,
    version: SemverSchema,
    kind: ElementKindSchema,
    name: LocalizedTextSchema,
    description: LocalizedTextSchema,
    /** Для SOURCE — []. */
    inputKinds: z.array(PayloadKindSchema),
    /** Для RECEIVER — []. */
    outputKinds: z.array(PayloadKindSchema),
    /** JSON Schema настроек узла (генерируется из Zod) — UI строит форму. */
    configSchema: JsonSchemaSchema,
    /** Ключи SettingDefinition с type = 'secret'. */
    requiredSecrets: z.array(SettingKeySchema).optional(),
    /** SOURCE умеет реактивный триггер. */
    supportsWatch: z.boolean().optional(),
    /** Только RECEIVER. */
    preserveIncomingKindDefault: z.boolean().optional(),
  })
  .superRefine((manifest, ctx) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    const { kind, inputKinds, outputKinds } = manifest;

    if (kind === 'SOURCE' && inputKinds.length > 0)
      issue('у SOURCE inputKinds = []', ['inputKinds']);
    if (kind !== 'SOURCE' && inputKinds.length === 0)
      issue(`у ${kind} нужен хотя бы один inputKind`, ['inputKinds']);
    if (kind === 'RECEIVER' && outputKinds.length > 0)
      issue('у RECEIVER outputKinds = []', ['outputKinds']);
    if (kind !== 'RECEIVER' && outputKinds.length === 0)
      issue(`у ${kind} нужен хотя бы один outputKind`, ['outputKinds']);
    if (hasDuplicates(inputKinds)) issue('inputKinds не должны повторяться', ['inputKinds']);
    if (hasDuplicates(outputKinds)) issue('outputKinds не должны повторяться', ['outputKinds']);

    if (manifest.supportsWatch !== undefined && kind !== 'SOURCE') {
      issue('supportsWatch допустим только у SOURCE', ['supportsWatch']);
    }
    if (manifest.preserveIncomingKindDefault !== undefined && kind !== 'RECEIVER') {
      issue('preserveIncomingKindDefault допустим только у RECEIVER', [
        'preserveIncomingKindDefault',
      ]);
    }
  });
export type ElementManifest = z.infer<typeof ElementManifestSchema>;

function hasDuplicates(kinds: readonly PayloadKind[]): boolean {
  return new Set(kinds).size !== kinds.length;
}
