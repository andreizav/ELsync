import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  LmStudioConfigSchema,
  providerConfigIssues,
  type AiProvider,
  type CreateAiProviderRequest,
  type ProviderType,
  type UpdateAiProviderRequest,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { SECRET_META_SELECT, SecretsService, toSecretMeta } from '../secrets/secrets.service.js';

const PROVIDER_SELECT = {
  id: true,
  type: true,
  name: true,
  baseUrl: true,
  enabled: true,
  config: true,
  secretId: true,
  lastCheckAt: true,
  lastCheckOk: true,
  secret: { select: SECRET_META_SELECT },
} as const satisfies Prisma.AiProviderSelect;

type ProviderRow = Prisma.AiProviderGetPayload<{ select: typeof PROVIDER_SELECT }>;

/** Имя секрета ключа провайдера: у одного типа может быть несколько провайдеров. */
export function providerSecretName(providerId: string): string {
  return `provider:${providerId}.apiKey`;
}

function toProvider(row: ProviderRow): AiProvider {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    baseUrl: row.baseUrl,
    enabled: row.enabled,
    apiKey: row.secret ? toSecretMeta(row.secret) : null,
    lastCheckAt: row.lastCheckAt?.toISOString() ?? null,
    lastCheckOk: row.lastCheckOk,
    config: (row.config as Record<string, unknown> | null) ?? null,
  };
}

function notFound(id: string): ElsyncError {
  return new ElsyncError(
    'PROVIDER_NOT_FOUND',
    'Провайдер не найден',
    { providerId: id },
    { status: 404 },
  );
}

function assertConfig(
  type: ProviderType,
  state: { hasApiKey: boolean; baseUrl: string | null },
): void {
  const issues = providerConfigIssues(type, state);
  if (issues.length > 0) {
    throw new ElsyncError(
      'PROVIDER_CONFIG_INVALID',
      issues.map((issue) => issue.message).join('; '),
      { issues: issues.map(({ field, message }) => ({ path: field, message })) },
      { status: 400 },
    );
  }
}

/** `config` провайдера: для LM_STUDIO — строго по `LmStudioConfigSchema`, остальным не нужен. */
export function parseProviderConfig(
  type: ProviderType,
  config: Record<string, unknown> | null | undefined,
): Prisma.InputJsonObject | typeof Prisma.DbNull | undefined {
  if (config === undefined) return undefined;
  if (config === null) return Prisma.DbNull;
  if (type !== 'LM_STUDIO') {
    throw new ElsyncError(
      'PROVIDER_CONFIG_INVALID',
      `Провайдер ${type} не поддерживает config`,
      { issues: [{ path: 'config', message: 'config поддерживается только для LM_STUDIO' }] },
      { status: 400 },
    );
  }
  const parsed = LmStudioConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new ElsyncError(
      'PROVIDER_CONFIG_INVALID',
      'Некорректный config LM Studio',
      {
        issues: parsed.error.issues.map((issue) => ({
          path: ['config', ...issue.path.map(String)].join('.'),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }
  return parsed.data as Prisma.InputJsonObject;
}

function referencesProvider(json: unknown, providerId: string): boolean {
  if (Array.isArray(json)) return json.some((item) => referencesProvider(item, providerId));
  return (
    typeof json === 'object' &&
    json !== null &&
    (json as { providerId?: unknown }).providerId === providerId
  );
}

/**
 * CRUD ИИ-провайдеров (§8.2, T03). Ключ API хранится как `Secret` (AES-256-GCM) и в ответах есть
 * только как `SecretMeta`. `check` и `models` — T08a.
 */
@Injectable()
export class ProvidersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string): Promise<AiProvider[]> {
    const rows = await this.prisma.aiProvider.findMany({
      where: { tenantId },
      select: PROVIDER_SELECT,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toProvider);
  }

  async get(tenantId: string, id: string): Promise<AiProvider> {
    const row = await this.prisma.aiProvider.findUnique({
      where: { id, tenantId },
      select: PROVIDER_SELECT,
    });
    if (!row) throw notFound(id);
    return toProvider(row);
  }

  async create(
    tenantId: string,
    request: CreateAiProviderRequest,
    actor: AuditActor,
  ): Promise<AiProvider> {
    assertConfig(request.type, {
      hasApiKey: request.apiKey !== undefined,
      baseUrl: request.baseUrl ?? null,
    });
    const config = parseProviderConfig(request.type, request.config) ?? Prisma.DbNull;
    return this.prisma.$transaction(async (tx) => {
      const id = randomUUID();
      const secret = request.apiKey
        ? await this.secrets.put(tenantId, providerSecretName(id), request.apiKey, actor, tx)
        : null;
      const row = await tx.aiProvider.create({
        data: {
          id,
          tenantId,
          type: request.type,
          name: request.name,
          baseUrl: request.baseUrl ?? null,
          enabled: request.enabled,
          config,
          secretId: secret?.secretId ?? null,
        },
        select: PROVIDER_SELECT,
      });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'provider.create',
          target: `provider:${id}`,
          details: { type: request.type, name: request.name, hasApiKey: secret !== null },
        },
        tx,
      );
      return toProvider(row);
    });
  }

  async update(
    tenantId: string,
    id: string,
    patch: UpdateAiProviderRequest,
    actor: AuditActor,
  ): Promise<AiProvider> {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.aiProvider.findUnique({
        where: { id, tenantId },
        select: PROVIDER_SELECT,
      });
      if (!current) throw notFound(id);

      const baseUrl = patch.baseUrl === undefined ? current.baseUrl : patch.baseUrl;
      const hasApiKey =
        patch.apiKey === undefined ? current.secretId !== null : patch.apiKey !== null;
      assertConfig(current.type, { hasApiKey, baseUrl });
      const config = parseProviderConfig(current.type, patch.config);

      let secretId = current.secretId;
      if (typeof patch.apiKey === 'string') {
        secretId = (
          await this.secrets.put(tenantId, providerSecretName(id), patch.apiKey, actor, tx)
        ).secretId;
      }
      const connectionChanged = patch.apiKey !== undefined || patch.baseUrl !== undefined;
      const row = await tx.aiProvider.update({
        where: { id, tenantId },
        data: {
          ...(patch.name !== undefined && { name: patch.name }),
          ...(patch.enabled !== undefined && { enabled: patch.enabled }),
          ...(config !== undefined && { config }),
          baseUrl,
          secretId: patch.apiKey === null ? null : secretId,
          // Прошлая проверка ключа/адреса больше не говорит о новых значениях.
          ...(connectionChanged && { lastCheckAt: null, lastCheckOk: null }),
        },
        select: PROVIDER_SELECT,
      });
      if (patch.apiKey === null && current.secretId) {
        await this.secrets.delete(tenantId, current.secretId, actor, tx);
      }
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'provider.update',
          target: `provider:${id}`,
          details: {
            fields: Object.keys(patch).filter(
              (key) => patch[key as keyof typeof patch] !== undefined,
            ),
            apiKey:
              patch.apiKey === undefined
                ? 'unchanged'
                : patch.apiKey === null
                  ? 'removed'
                  : 'replaced',
          },
        },
        tx,
      );
      return toProvider(row);
    });
  }

  /** Провайдер в профиле модели удалить нельзя — сначала выберите другую модель (§11.2). */
  async delete(tenantId: string, id: string, actor: AuditActor): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.aiProvider.findUnique({
        where: { id, tenantId },
        select: PROVIDER_SELECT,
      });
      if (!current) throw notFound(id);
      const profiles = await tx.modelProfile.findMany({
        where: { tenantId },
        select: { purpose: true, primary: true, fallbacks: true },
      });
      const purposes = profiles
        .filter((p) => referencesProvider(p.primary, id) || referencesProvider(p.fallbacks, id))
        .map((p) => p.purpose);
      if (purposes.length > 0) {
        throw new ElsyncError(
          'PROVIDER_IN_USE',
          'Провайдер выбран в профилях моделей',
          { providerId: id, purposes },
          { status: 409 },
        );
      }
      await tx.aiProvider.delete({ where: { id, tenantId } });
      if (current.secretId) await this.secrets.delete(tenantId, current.secretId, actor, tx);
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'provider.delete',
          target: `provider:${id}`,
          details: { type: current.type, name: current.name },
        },
        tx,
      );
    });
  }
}
