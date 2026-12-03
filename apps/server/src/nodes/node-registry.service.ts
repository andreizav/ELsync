import { Injectable } from '@nestjs/common';
import {
  ElementCatalogItemSchema,
  ElementExposureSchema,
  ElementManifestSchema,
  type ElementCatalogItem,
  type ElementManifest,
  type ElementsQuery,
  canonicalNodeKey,
  resolveNodeKey,
  type JsonSchema,
  elementKindFromNodeKind,
  nodeKindFromElementKind,
  type PayloadKind,
} from '@elsync/shared';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { NodeDefinition as ElementDefinition } from '../generated/prisma/client.js';
import type { DefinedElement } from './define-node.js';
import type {
  ActionHandlerV3,
  ManipulatorHandler,
  ReceiverHandler,
  SourceHandler,
} from './node-handler.js';
import { BUILTIN_ELEMENTS } from './index.js';

export type ElementHandler = SourceHandler | ManipulatorHandler | ReceiverHandler | ActionHandlerV3;

export interface RegisteredElement {
  definition: DefinedElement;
  handler?: ElementHandler;
}

function registryKey(key: string, version: string): string {
  return `${canonicalNodeKey(key)}@${version}`;
}

/**
 * Реестр реализаций и каталог элементов (§2.2, §4.2, §10.7).
 * Схемы `configSchema`/`inputSchema`/`outputSchema` проверяются через Zod (если зарегистрирован
 * исходник) или `Ajv2020` (Draft 2020-12 JSON Schema из БД).
 */
@Injectable()
export class NodeRegistry {
  private readonly entries = new Map<string, RegisteredElement>();
  private readonly ajv = new Ajv2020({ useDefaults: true, strict: false, allErrors: true });
  private readonly compiledCache = new Map<string, ValidateFunction>();

  constructor(private readonly prisma: PrismaService) {
    for (const def of BUILTIN_ELEMENTS) {
      this.entries.set(registryKey(def.manifest.key, def.manifest.version), { definition: def });
    }
  }

  register(definition: DefinedElement, handler?: ElementHandler): void {
    const id = registryKey(definition.manifest.key, definition.manifest.version);
    const existing = this.entries.get(id);
    this.entries.set(id, {
      definition,
      handler: handler ?? existing?.handler,
    });
  }

  registerHandler(key: string, handler: ElementHandler, version = '1.0.0'): void {
    const id = registryKey(key, version);
    const existing = this.entries.get(id);
    if (!existing) {
      throw new ElsyncError(
        'ELEMENT_NOT_REGISTERED',
        `Элемент ${id} не зарегистрирован в NodeRegistry`,
        { key, version },
      );
    }
    this.entries.set(id, { ...existing, handler });
  }

  getHandler(key: string, version: string): ElementHandler | undefined {
    return this.entries.get(registryKey(key, version))?.handler;
  }

  getRegisteredDefinition(key: string, version: string): DefinedElement | undefined {
    return this.entries.get(registryKey(key, version))?.definition;
  }

  async listCatalog(tenantId: string, query: ElementsQuery = {}): Promise<ElementCatalogItem[]> {
    const rows = await this.prisma.nodeDefinition.findMany({
      where: {
        tenantId,
        ...(query.kind !== undefined && { kind: nodeKindFromElementKind(query.kind) }),
        ...(query.status !== undefined && { status: query.status }),
      },
      orderBy: [{ kind: 'asc' }, { key: 'asc' }, { version: 'desc' }],
    });
    return rows.map((row) => this.toCatalogItem(row));
  }

  /**
   * Ключ из REST/MCP V3 → ключ строки каталога: алиас встроенного узла (`NODE_KEY_ALIASES`) или
   * V3-имя сгенерированного V2-узла (`x.y.action` → `x.y`). Не найден — каноничный ключ как есть.
   */
  async resolveCatalogKey(tenantId: string, key: string): Promise<string> {
    const canonical = canonicalNodeKey(key);
    const exact = await this.prisma.nodeDefinition.findFirst({
      where: { tenantId, key: canonical },
      select: { id: true },
    });
    if (exact) return canonical;
    const rows = await this.prisma.nodeDefinition.findMany({
      where: { tenantId },
      select: { key: true, kind: true },
      distinct: ['key'],
    });
    const match = rows.find(
      (row) => resolveNodeKey(row.key, elementKindFromNodeKind(row.kind)) === key,
    );
    return match?.key ?? canonical;
  }

  async getCatalogItem(
    tenantId: string,
    key: string,
    version: string,
  ): Promise<ElementCatalogItem> {
    const row = await this.prisma.nodeDefinition.findUnique({
      where: { tenantId_key_version: { tenantId, key: canonicalNodeKey(key), version } },
    });
    if (!row) {
      throw new ElsyncError(
        'ELEMENT_NOT_FOUND',
        `Элемент ${key}@${version} не найден`,
        { key, version },
        { status: 404 },
      );
    }
    return this.toCatalogItem(row);
  }

  async findLatestVersion(
    tenantId: string,
    key: string,
    version?: string,
  ): Promise<ElementCatalogItem> {
    if (version !== undefined) {
      return this.getCatalogItem(tenantId, key, version);
    }
    const row = await this.prisma.nodeDefinition.findFirst({
      where: { tenantId, key: canonicalNodeKey(key), status: 'PUBLISHED' },
      orderBy: { createdAt: 'desc' },
    });
    if (!row) {
      throw new ElsyncError(
        'ELEMENT_NOT_FOUND',
        `Опубликованный элемент ${key} не найден`,
        { key },
        { status: 404 },
      );
    }
    return this.toCatalogItem(row);
  }

  validateConfig(
    manifest: ElementManifest,
    config: unknown,
    errorCode = 'ELEMENT_CONFIG_INVALID',
  ): unknown {
    const def = this.getRegisteredDefinition(manifest.key, manifest.version);
    if (def) {
      const parsed = def.config.safeParse(config);
      if (!parsed.success) {
        throw new ElsyncError(
          errorCode,
          `Некорректный config элемента ${manifest.key}@${manifest.version}`,
          {
            issues: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
          { status: 400 },
        );
      }
      return parsed.data;
    }
    return this.validateJsonSchema(
      manifest.configSchema,
      structuredCloneSafe(config),
      errorCode,
      `Некорректный config элемента ${manifest.key}@${manifest.version}`,
    );
  }

  validateJsonSchema(
    schema: JsonSchema,
    value: unknown,
    errorCode: string,
    message: string,
  ): unknown {
    const key = JSON.stringify(schema);
    let validate = this.compiledCache.get(key);
    if (!validate) {
      validate = this.ajv.compile(schema);
      this.compiledCache.set(key, validate);
    }
    const ok = validate(value);
    if (!ok) {
      throw new ElsyncError(
        errorCode,
        message,
        {
          issues: (validate.errors ?? []).map((e) => ({
            path: e.instancePath || '/',
            message: e.message ?? 'schema mismatch',
          })),
        },
        { status: 400 },
      );
    }
    return value;
  }

  toCatalogItem(row: ElementDefinition): ElementCatalogItem {
    const reg = this.getRegisteredDefinition(row.key, row.version)?.manifest;
    const exposure = ElementExposureSchema.parse({
      api: row.exposeApi,
      mcp: row.exposeMcp,
      ...(reg?.exposure?.mcpToolName !== undefined && { mcpToolName: reg.exposure.mcpToolName }),
      ...(reg?.exposure?.scopes !== undefined && { scopes: reg.exposure.scopes }),
    });
    const manifest = ElementManifestSchema.parse({
      key: row.key,
      version: row.version,
      kind: elementKindFromNodeKind(row.kind),
      name: row.name,
      description: row.description,
      configSchema: row.configSchema,
      inputKinds: row.inputKinds as PayloadKind[],
      outputKinds: row.outputKinds as PayloadKind[],
      requiredSecrets: row.requiredSecrets.length > 0 ? row.requiredSecrets : undefined,
      ...(reg?.supportsWatch !== undefined && { supportsWatch: reg.supportsWatch }),
      ...(reg?.preserveIncomingKindDefault !== undefined && {
        preserveIncomingKindDefault: reg.preserveIncomingKindDefault,
      }),
      ...(row.inputSchema !== null && { inputSchema: row.inputSchema }),
      ...(row.outputSchema !== null && { outputSchema: row.outputSchema }),
      ...(reg?.uiSchema !== undefined && { uiSchema: reg.uiSchema }),
      ...(reg?.activationModes !== undefined && { activationModes: reg.activationModes }),
      ...(row.kind === 'ACTION' && reg?.inputPorts !== undefined && { inputPorts: reg.inputPorts }),
      ...(row.kind === 'ACTION' &&
        reg?.outputPorts !== undefined && { outputPorts: reg.outputPorts }),
      executionModel: reg?.executionModel ?? 'sync',
      exposure,
    });
    return ElementCatalogItemSchema.parse({
      manifest,
      status: row.status,
      origin: row.origin,
    });
  }
}

function structuredCloneSafe(value: unknown): unknown {
  if (value === undefined || value === null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value)) as unknown;
}
