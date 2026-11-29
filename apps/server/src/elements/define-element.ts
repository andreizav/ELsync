import { ElementManifestSchema, type ElementKind, type ElementManifest } from '@elsync/shared';
import { z } from 'zod';

/** Элемент каталога: манифест + Zod-схема настроек узла + путь к реализации в репозитории. */
export interface DefinedElement<C extends z.ZodType = z.ZodType> {
  manifest: ElementManifest;
  config: C;
  /** `apps/server/src/elements/<kind>/<key>/` (§10.7) */
  implementationPath: string;
}

export type ElementSpec<C extends z.ZodType> = Omit<ElementManifest, 'configSchema'> & {
  config: C;
};

const KIND_DIR: Record<ElementKind, string> = {
  SOURCE: 'source',
  MANIPULATOR: 'manipulator',
  RECEIVER: 'receiver',
};

export function elementImplementationPath(kind: ElementKind, key: string): string {
  return `apps/server/src/elements/${KIND_DIR[kind]}/${key}/`;
}

/**
 * Собирает манифест: `configSchema` генерируется из Zod (форма UI видит входную форму схемы —
 * поля с default необязательны), затем манифест валидируется контрактом из `@elsync/shared`.
 */
export function defineElement<C extends z.ZodType>({
  config,
  ...spec
}: ElementSpec<C>): DefinedElement<C> {
  const manifest = ElementManifestSchema.parse({
    ...spec,
    configSchema: z.toJSONSchema(config, { io: 'input' }),
  });
  return {
    manifest,
    config,
    implementationPath: elementImplementationPath(manifest.kind, manifest.key),
  };
}
