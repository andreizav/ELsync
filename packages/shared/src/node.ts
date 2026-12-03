import { z } from 'zod';
import { JsonSchemaSchema, LocalizedTextSchema, SemverSchema } from './common.js';
import { ExecutionModelSchema, LifecycleStatusSchema, type ElementKind } from './element.js';
import { ItemKindSchema } from './execution-data.js';
import { SettingKeySchema } from './settings.js';

/**
 * Узлы V3 (spec §3.3, заменяет `element.ts`): TRIGGER → ACTION → DESTINATION.
 * Рантайм-интерфейсы обработчиков (Buffer, AbortSignal) — на сервере (`nodes/node-handler.ts`).
 */

export const NodeKindSchema = z.enum(['TRIGGER', 'ACTION', 'DESTINATION']);
export type NodeKind = z.infer<typeof NodeKindSchema>;

/** Суффикс ключа = вид узла (`image.grayscale.action`, `ui.notify.delivery`). */
export const NODE_KEY_SUFFIXES = {
  TRIGGER: ['trigger'],
  ACTION: ['action'],
  DESTINATION: ['destination', 'delivery'],
} as const satisfies Record<NodeKind, readonly string[]>;

/** Ключ узла V3: ≥ 3 сегментов, последний — вид (`trigger | action | destination | delivery`). */
export const NodeKeySchema = z
  .string()
  .max(128)
  .regex(
    /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*\.(?:trigger|action|destination|delivery)$/,
    'ключ узла вида image.grayscale.action (суффикс — вид узла)',
  );
export type NodeKey = z.infer<typeof NodeKeySchema>;

/** Вид узла по суффиксу ключа или `null` для ключа V2. */
export function nodeKindOfKey(key: string): NodeKind | null {
  const suffix = key.slice(key.lastIndexOf('.') + 1);
  for (const kind of NodeKindSchema.options) {
    if ((NODE_KEY_SUFFIXES[kind] as readonly string[]).includes(suffix)) return kind;
  }
  return null;
}

export const NodeVisibilitySchema = z.enum(['private', 'marketplace']);
export type NodeVisibility = z.infer<typeof NodeVisibilitySchema>;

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

/** Внешняя публикация Action — строго opt-in (по умолчанию закрыто). */
export const NodeExposureSchema = z.strictObject({
  asMcp: z.boolean().default(false),
  asApi: z.boolean().default(false),
  visibility: NodeVisibilitySchema.default('private'),
  /** По умолчанию `node__<key с _ вместо .>` (`nodeMcpToolName`). */
  mcpToolName: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/, 'имя MCP-инструмента: [a-zA-Z0-9_-]{1,64}')
    .optional(),
  scopes: z.array(z.string().min(1)).default([]),
});
export type NodeExposure = z.infer<typeof NodeExposureSchema>;

export const NODE_EXPOSURE_CLOSED: NodeExposure = {
  asMcp: false,
  asApi: false,
  visibility: 'private',
  scopes: [],
};

/** Имя MCP-инструмента узла: `image.grayscale.action` → `node__image_grayscale_action`. */
export function nodeMcpToolName(key: string): string {
  return `node__${key.replace(/[.-]/g, '_')}`;
}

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

export const NodeManifestSchema = z
  .strictObject({
    key: NodeKeySchema,
    version: SemverSchema,
    kind: NodeKindSchema,
    name: LocalizedTextSchema,
    description: LocalizedTextSchema,
    /** TRIGGER — []; Merge — 2+. */
    inputPorts: z.array(NodePortSchema),
    /** DESTINATION — []; If — true/false. */
    outputPorts: z.array(NodePortSchema),
    inputKinds: z.array(ItemKindSchema),
    outputKinds: z.array(ItemKindSchema),
    /** Zod → JSON Schema; секреты — только `secret://<id>`. */
    configSchema: JsonSchemaSchema,
    /** Уровень 1 (контролы) + `customSlotSlug` (Уровень 2). */
    uiSchema: JsonSchemaSchema.optional(),
    /** Только ACTION: аргумент вызова через api/mcp. */
    inputSchema: JsonSchemaSchema.optional(),
    /** Только ACTION: результат. */
    outputSchema: JsonSchemaSchema.optional(),
    executionModel: ExecutionModelSchema.default('sync'),
    exposure: NodeExposureSchema.default(NODE_EXPOSURE_CLOSED),
    /** Только TRIGGER. */
    activationModes: z.array(TriggerActivationModeSchema).optional(),
    requiredSecrets: z.array(SettingKeySchema).optional(),
  })
  .superRefine((m, ctx) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    if (nodeKindOfKey(m.key) !== m.kind) {
      issue(`суффикс ключа ${m.key} не соответствует виду ${m.kind}`, ['key']);
    }
    if (m.kind === 'TRIGGER') {
      if (m.inputPorts.length > 0) issue('у TRIGGER inputPorts = []', ['inputPorts']);
      if (m.inputKinds.length > 0) issue('у TRIGGER inputKinds = []', ['inputKinds']);
    } else if (m.inputPorts.length === 0) {
      issue(`у ${m.kind} нужен хотя бы один входной порт`, ['inputPorts']);
    }
    if (m.kind === 'DESTINATION') {
      if (m.outputPorts.length > 0) issue('у DESTINATION outputPorts = []', ['outputPorts']);
      if (m.outputKinds.length > 0) issue('у DESTINATION outputKinds = []', ['outputKinds']);
    } else if (m.outputPorts.length === 0) {
      issue(`у ${m.kind} нужен хотя бы один выходной порт`, ['outputPorts']);
    }
    for (const side of ['inputPorts', 'outputPorts'] as const) {
      const names = m[side].map((p) => p.name);
      if (new Set(names).size !== names.length) issue('имена портов не должны повторяться', [side]);
    }
    if (m.kind !== 'ACTION') {
      for (const field of ['inputSchema', 'outputSchema'] as const) {
        if (m[field] !== undefined) issue(`${field} допустим только у ACTION`, [field]);
      }
      if (m.exposure.asMcp || m.exposure.asApi) {
        issue('вне графа (api/mcp) вызываются только ACTION', ['exposure']);
      }
    }
    if (m.activationModes !== undefined && m.kind !== 'TRIGGER') {
      issue('activationModes допустимы только у TRIGGER', ['activationModes']);
    }
    if (m.exposure.mcpToolName !== undefined && !m.exposure.asMcp) {
      issue('mcpToolName задаётся только при exposure.asMcp', ['exposure', 'mcpToolName']);
    }
  });
export type NodeManifest = z.infer<typeof NodeManifestSchema>;
export type NodeManifestInput = z.input<typeof NodeManifestSchema>;

/** Фактическое имя MCP-инструмента Action или `null`, если узел не опубликован в MCP. */
export function nodeToolName(manifest: Pick<NodeManifest, 'key' | 'exposure'>): string | null {
  if (!manifest.exposure.asMcp) return null;
  return manifest.exposure.mcpToolName ?? nodeMcpToolName(manifest.key);
}

export const NodeCatalogOriginSchema = z.enum(['BUILTIN', 'GENERATED']);

/** Узел каталога (`GET /nodes`). */
export const NodeCatalogItemSchema = z.strictObject({
  manifest: NodeManifestSchema,
  status: LifecycleStatusSchema,
  origin: NodeCatalogOriginSchema,
});
export type NodeCatalogItem = z.infer<typeof NodeCatalogItemSchema>;

// ── Переход V2 → V3 (до V3-28) ─────────────────────────────────────

/** Ключи встроенных узлов V2 → V3 (`docs/v3-refactor-plan.md`, «Ключи встроенных узлов»). */
export const NODE_KEY_ALIASES: Readonly<Record<string, NodeKey>> = {
  'local.folder.source': 'local.folder.trigger',
  'gdrive.folder.source': 'gdrive.folder.trigger',
  'image.grayscale': 'image.grayscale.action',
  'llm.transform': 'llm.transform.action',
  'local.folder.receiver': 'local.folder.destination',
  'gdrive.folder.receiver': 'gdrive.folder.destination',
  'ui.notify.receiver': 'ui.notify.delivery',
};

/**
 * Каноничный ключ для поиска в каталоге/реестре: V2-ключ встроенного узла → V3 по
 * `NODE_KEY_ALIASES`, любой другой ключ (V3 или сгенерированный) — без изменений.
 */
export function canonicalNodeKey(key: string): string {
  return NODE_KEY_ALIASES[key] ?? key;
}

/**
 * Все имена MCP-инструмента узла, принимаемые шлюзом: `node__<ключ V3>` (основное) и переходные
 * `element__<ключ V3>` / `element__<ключ V2>` для встроенных узлов (до V3-28).
 */
export function nodeMcpToolNames(key: string): string[] {
  const canonical = canonicalNodeKey(key);
  const legacy = Object.entries(NODE_KEY_ALIASES)
    .filter(([, to]) => to === canonical)
    .map(([from]) => from);
  return [
    nodeMcpToolName(canonical),
    ...[canonical, ...legacy].map((k) => `element__${k.replaceAll('.', '_')}`),
  ];
}

const KIND_FROM_ELEMENT: Record<ElementKind, NodeKind> = {
  SOURCE: 'TRIGGER',
  MANIPULATOR: 'ACTION',
  RECEIVER: 'DESTINATION',
};

export function nodeKindFromElementKind(kind: ElementKind): NodeKind {
  return KIND_FROM_ELEMENT[kind];
}

export function elementKindFromNodeKind(kind: NodeKind): ElementKind {
  const found = (Object.keys(KIND_FROM_ELEMENT) as ElementKind[]).find(
    (k) => KIND_FROM_ELEMENT[k] === kind,
  );
  return found ?? 'MANIPULATOR';
}

/** Вид узла V2 по ключу: `.source`/`.trigger` → SOURCE, `.receiver`/`.destination`/`.delivery` → RECEIVER, иначе MANIPULATOR. */
export function guessElementKind(elementKey: string): ElementKind {
  if (/\.(source|trigger)$/.test(elementKey)) return 'SOURCE';
  if (/\.(receiver|destination|delivery)$/.test(elementKey)) return 'RECEIVER';
  return 'MANIPULATOR';
}

/**
 * Ключ V2 → V3: таблица `NODE_KEY_ALIASES`, иначе замена суффикса по виду
 * (`x.source` → `x.trigger`, `x.receiver` → `x.destination`, манипулятор `x.y` → `x.y.action`).
 * Ключ V3 возвращается как есть.
 */
export function resolveNodeKey(key: string, kind?: ElementKind): NodeKey {
  const alias = NODE_KEY_ALIASES[key];
  if (alias) return alias;
  if (nodeKindOfKey(key) !== null) return key;
  const elementKind = kind ?? guessElementKind(key);
  const base = key.replace(/\.(source|receiver)$/, '');
  const suffix = { SOURCE: 'trigger', MANIPULATOR: 'action', RECEIVER: 'destination' }[elementKind];
  return `${base}.${suffix}`;
}

/** Имена портов узла (V3-13). */
export interface NodePortNames {
  inputs: string[];
  outputs: string[];
}

/**
 * Порты узла: из манифеста/каталога (`input_ports`/`output_ports`), а если их нет (узлы V2) —
 * по виду: TRIGGER `[] → [main]`, ACTION `[main] → [main]`, DESTINATION `[main] → []`.
 */
export function nodePortNames(
  kind: NodeKind,
  inputPorts?: readonly { name: string }[] | null,
  outputPorts?: readonly { name: string }[] | null,
): NodePortNames {
  const fallbackIn = kind === 'TRIGGER' ? [] : [MAIN_PORT];
  const fallbackOut = kind === 'DESTINATION' ? [] : [MAIN_PORT];
  return {
    inputs: inputPorts && inputPorts.length > 0 ? inputPorts.map((p) => p.name) : fallbackIn,
    outputs: outputPorts && outputPorts.length > 0 ? outputPorts.map((p) => p.name) : fallbackOut,
  };
}
