import { Injectable } from '@nestjs/common';
import {
  SettingDefinitionSchema,
  settingValueSchema,
  type SettingDefinition,
  type SettingValueView,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { zodIssues } from '../common/zod-validation.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { SECRET_META_SELECT, SecretsService, toSecretMeta } from '../secrets/secrets.service.js';

type DefinitionRow = Prisma.SettingDefinitionGetPayload<{
  include: { value: { include: { secret: { select: typeof SECRET_META_SELECT } } } };
}>;

const WITH_VALUE = {
  value: { include: { secret: { select: SECRET_META_SELECT } } },
} as const satisfies Prisma.SettingDefinitionInclude;

/** Имя секрета значения настройки (§6: `setting:<key>`). */
export function settingSecretName(key: string): string {
  return `setting:${key}`;
}

function toDefinition(row: DefinitionRow): SettingDefinition {
  return SettingDefinitionSchema.parse({
    key: row.key,
    group: row.group,
    label: row.label,
    ...(row.help !== null && { help: row.help }),
    type: row.type,
    ...(row.type === 'select' && { options: row.options }),
    required: row.required,
    origin: row.origin,
  });
}

function toValueView(row: DefinitionRow): SettingValueView {
  const stored = row.value;
  const secret = row.type === 'secret' && stored?.secret ? toSecretMeta(stored.secret) : null;
  const value =
    row.type === 'secret' ? null : ((stored?.value ?? null) as SettingValueView['value']);
  return {
    key: row.key,
    type: row.type as SettingValueView['type'],
    isSet: row.type === 'secret' ? secret !== null : value !== null,
    value,
    secret,
    updatedAt: stored ? stored.updatedAt.toISOString() : null,
  };
}

/**
 * Определения и значения настроек (§3.5, §8.2). Значение секрета шифруется `SecretsService` и
 * наружу не возвращается — только `SecretMeta` (`••••last4`).
 */
@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
  ) {}

  async listDefinitions(tenantId: string): Promise<SettingDefinition[]> {
    const rows = await this.prisma.settingDefinition.findMany({
      where: { tenantId },
      include: WITH_VALUE,
      orderBy: [{ group: 'asc' }, { key: 'asc' }],
    });
    return rows.map(toDefinition);
  }

  async listValues(tenantId: string): Promise<SettingValueView[]> {
    const rows = await this.prisma.settingDefinition.findMany({
      where: { tenantId },
      include: WITH_VALUE,
      orderBy: [{ group: 'asc' }, { key: 'asc' }],
    });
    return rows.map(toValueView);
  }

  /** `null` — сбросить значение (секрет удаляется). */
  async putValue(
    tenantId: string,
    key: string,
    value: unknown,
    actor: AuditActor,
  ): Promise<SettingValueView> {
    return this.prisma.$transaction(async (tx) => {
      const definition = await tx.settingDefinition.findUnique({
        where: { tenantId_key: { tenantId, key } },
        include: WITH_VALUE,
      });
      if (!definition) {
        throw new ElsyncError(
          'SETTING_NOT_FOUND',
          `Настройка ${key} не найдена`,
          { key },
          { status: 404 },
        );
      }
      const contract = toDefinition(definition);
      const target = `setting:${key}`;

      if (value === null) {
        const stored = definition.value;
        if (stored) {
          await tx.settingValue.delete({ where: { id: stored.id } });
          if (stored.secretId) await this.secrets.delete(tenantId, stored.secretId, actor, tx);
        }
        await this.audit.record(
          {
            tenantId,
            actor,
            action: 'setting.clear',
            target,
            details: { key, type: contract.type },
          },
          tx,
        );
      } else {
        const parsed = settingValueSchema(contract).safeParse(value);
        if (!parsed.success) {
          throw new ElsyncError(
            'SETTING_VALUE_INVALID',
            `Недопустимое значение настройки ${key}`,
            { key, issues: zodIssues(parsed.error) },
            { status: 400 },
          );
        }
        if (contract.type === 'secret') {
          const meta = await this.secrets.put(
            tenantId,
            settingSecretName(key),
            parsed.data as string,
            actor,
            tx,
          );
          await tx.settingValue.upsert({
            where: { definitionId: definition.id },
            create: {
              tenantId,
              definitionId: definition.id,
              value: Prisma.DbNull,
              secretId: meta.secretId,
            },
            update: { value: Prisma.DbNull, secretId: meta.secretId },
          });
        } else {
          const json = parsed.data as Prisma.InputJsonValue;
          await tx.settingValue.upsert({
            where: { definitionId: definition.id },
            create: { tenantId, definitionId: definition.id, value: json },
            update: { value: json, secretId: null },
          });
        }
        // Значения в аудит не пишутся: строковые настройки тоже бывают чувствительными.
        await this.audit.record(
          {
            tenantId,
            actor,
            action: 'setting.update',
            target,
            details: { key, type: contract.type },
          },
          tx,
        );
      }

      const updated = await tx.settingDefinition.findUniqueOrThrow({
        where: { id: definition.id },
        include: WITH_VALUE,
      });
      return toValueView(updated);
    });
  }
}
