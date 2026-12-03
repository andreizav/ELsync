import {
  ElementManifestSchema,
  type ElementExposureSchema,
  type ElementKind,
  type ElementManifest,
  type ExecutionModel,
  type JsonSchema,
} from '@elsync/shared';
import { z } from 'zod';

/** Элемент каталога: манифест + Zod-схема настроек узла + путь к реализации в репозитории. */
export interface DefinedElement<C extends z.ZodType = z.ZodType> {
  manifest: ElementManifest;
  config: C;
  /** `apps/server/src/nodes/{triggers,actions,destinations}/<key>/` (§10.7) */
  implementationPath: string;
}

/**
 * `input`/`output` — Zod-схемы вызова манипулятора через API/MCP (§3.2.1); из них генерируются
 * `inputSchema`/`outputSchema` манифеста. Не заданы — действует общая схема вызова.
 */
export type ElementSpec<C extends z.ZodType> = Omit<
  ElementManifest,
  'configSchema' | 'inputSchema' | 'outputSchema' | 'executionModel' | 'exposure'
> & {
  config: C;
  input?: z.ZodType;
  output?: z.ZodType;
  executionModel?: ExecutionModel;
  exposure?: z.input<typeof ElementExposureSchema>;
  uiSchema?: JsonSchema;
};

const KIND_DIR: Record<ElementKind, string> = {
  SOURCE: 'triggers',
  MANIPULATOR: 'actions',
  RECEIVER: 'destinations',
};

export function elementImplementationPath(kind: ElementKind, key: string): string {
  return `apps/server/src/nodes/${KIND_DIR[kind]}/${key}/`;
}

/**
 * Собирает манифест: `configSchema` генерируется из Zod (форма UI видит входную форму схемы —
 * поля с default необязательны), затем манифест валидируется контрактом из `@elsync/shared`.
 */
export function defineElement<C extends z.ZodType>({
  config,
  input,
  output,
  ...spec
}: ElementSpec<C>): DefinedElement<C> {
  const manifest = ElementManifestSchema.parse({
    ...spec,
    configSchema: z.toJSONSchema(config, { io: 'input' }),
    ...(input && { inputSchema: z.toJSONSchema(input, { io: 'input' }) }),
    ...(output && { outputSchema: z.toJSONSchema(output, { io: 'output' }) }),
  });
  return {
    manifest,
    config,
    implementationPath: elementImplementationPath(manifest.kind, manifest.key),
  };
}
