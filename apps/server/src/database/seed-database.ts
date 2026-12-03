import {
  DEFAULT_TENANT_ID,
  elementExposure,
  nodeKindFromElementKind,
  type ModelPurpose,
  type SettingDefinition,
} from '@elsync/shared';
import { BUILTIN_ELEMENTS } from '../nodes/index.js';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import { migrateBuiltinNodeKeys, type NodeKeyMigrationSummary } from './node-key-migration.js';

/**
 * Единственный tenant (spec §8): `owner` с 🔒 V3-05 (переход с `local` — `tenant:migrate-owner`).
 * @deprecated Переходное имя — используйте `DEFAULT_TENANT_ID` из `@elsync/shared` (снимается в V3-28).
 */
export const LOCAL_TENANT_ID = DEFAULT_TENANT_ID;

/**
 * Фиксированные id сидируемых строк: повторный seed находит их по id и не создаёт дублей,
 * а переименование пользователем (папки, устройства) не перетирается.
 */
export const LOCAL_OWNER_USER_ID = '00000000-0000-4000-8000-000000000001';
export const LOCAL_SERVER_DEVICE_ID = '00000000-0000-4000-8000-000000000002';
export const INBOX_FOLDER_ID = '00000000-0000-4000-8000-000000000003';

/** Профили, которые создаёт seed (§11.2) — пустыми: modelId не захардкожены. */
export const SEEDED_MODEL_PURPOSES = [
  'routine_build',
  'element_runtime',
  'alert_resolver',
] as const satisfies readonly ModelPurpose[];

export interface SeedOptions {
  /** Определения настроек из `config/settings/definitions/*.json` (уже провалидированы). */
  settingDefinitions: readonly SettingDefinition[];
  /** Имя SERVER-устройства (hostname). */
  serverName: string;
}

export interface SeedSummary {
  elementDefinitions: number;
  settingDefinitions: number;
  modelProfiles: number;
  /** V3-06: ключи встроенных узлов V2 → V3 (повторный seed — нули). */
  nodeKeys: NodeKeyMigrationSummary;
}

/**
 * Идемпотентный seed (§6, V3): tenant `owner`, OWNER, SERVER-устройство, папка «Входящие»,
 * встроенные ElementDefinition, SettingDefinition, пустые ModelProfile. `ModelPrice` не создаётся.
 *
 * Что принадлежит коду (манифесты элементов, определения настроек) — обновляется при каждом
 * запуске; что принадлежит пользователю (имена, выбранные модели) — только создаётся.
 */
export async function seedDatabase(
  prisma: PrismaClient,
  options: SeedOptions,
): Promise<SeedSummary> {
  return prisma.$transaction(
    async (tx) => {
      await tx.tenant.upsert({
        where: { id: LOCAL_TENANT_ID },
        create: { id: LOCAL_TENANT_ID, name: 'Owner' },
        update: {},
      });

      await tx.user.upsert({
        where: { id: LOCAL_OWNER_USER_ID },
        create: {
          id: LOCAL_OWNER_USER_ID,
          tenantId: LOCAL_TENANT_ID,
          displayName: 'Владелец',
          role: 'OWNER',
          isLocalOwner: true,
        },
        // Режим LOCAL_OWNER опирается на этого пользователя — роль и флаг восстанавливаются.
        update: { role: 'OWNER', isLocalOwner: true },
      });

      await tx.device.upsert({
        where: { id: LOCAL_SERVER_DEVICE_ID },
        create: {
          id: LOCAL_SERVER_DEVICE_ID,
          tenantId: LOCAL_TENANT_ID,
          name: options.serverName,
          category: 'SERVER',
          status: 'ONLINE',
          capabilities: [],
          networkPolicy: 'LOCAL',
          meta: {},
        },
        update: {},
      });

      await tx.folder.upsert({
        where: { id: INBOX_FOLDER_ID },
        create: {
          id: INBOX_FOLDER_ID,
          tenantId: LOCAL_TENANT_ID,
          parentId: null,
          name: 'Входящие',
          sortOrder: 0,
        },
        update: {},
      });

      const nodeKeys = await migrateBuiltinNodeKeys(tx, LOCAL_TENANT_ID);

      for (const { manifest, implementationPath } of BUILTIN_ELEMENTS) {
        const exposure = elementExposure(manifest);
        const fields = {
          kind: nodeKindFromElementKind(manifest.kind),
          origin: 'BUILTIN',
          status: 'PUBLISHED',
          name: manifest.name,
          description: manifest.description,
          configSchema: manifest.configSchema as Prisma.InputJsonObject,
          inputKinds: manifest.inputKinds,
          outputKinds: manifest.outputKinds,
          requiredSecrets: manifest.requiredSecrets ?? [],
          inputSchema:
            (manifest.inputSchema as Prisma.InputJsonObject | undefined) ?? Prisma.DbNull,
          outputSchema:
            (manifest.outputSchema as Prisma.InputJsonObject | undefined) ?? Prisma.DbNull,
          exposeApi: exposure.api,
          exposeMcp: exposure.mcp,
          // V3-14: именованные порты (If/Merge); без них — `main` по виду узла
          inputPorts: (manifest.inputPorts as Prisma.InputJsonArray | undefined) ?? Prisma.DbNull,
          outputPorts: (manifest.outputPorts as Prisma.InputJsonArray | undefined) ?? Prisma.DbNull,
          implementationPath,
        } as const;
        await tx.nodeDefinition.upsert({
          where: {
            tenantId_key_version: {
              tenantId: LOCAL_TENANT_ID,
              key: manifest.key,
              version: manifest.version,
            },
          },
          create: {
            tenantId: LOCAL_TENANT_ID,
            key: manifest.key,
            version: manifest.version,
            ...fields,
          },
          update: fields,
        });
      }

      for (const def of options.settingDefinitions) {
        const fields = {
          group: def.group,
          label: def.label,
          help: def.help ?? Prisma.DbNull,
          type: def.type,
          options: def.options ?? [],
          required: def.required,
          origin: def.origin,
        };
        await tx.settingDefinition.upsert({
          where: { tenantId_key: { tenantId: LOCAL_TENANT_ID, key: def.key } },
          create: { tenantId: LOCAL_TENANT_ID, key: def.key, ...fields },
          update: fields,
        });
      }

      for (const purpose of SEEDED_MODEL_PURPOSES) {
        await tx.modelProfile.upsert({
          where: { tenantId_purpose: { tenantId: LOCAL_TENANT_ID, purpose } },
          // Пустой профиль: модель не выбрана (§11.2). Выбор пользователя повторный seed не трогает.
          create: { tenantId: LOCAL_TENANT_ID, purpose, primary: Prisma.JsonNull, fallbacks: [] },
          update: {},
        });
      }

      return {
        elementDefinitions: BUILTIN_ELEMENTS.length,
        settingDefinitions: options.settingDefinitions.length,
        modelProfiles: SEEDED_MODEL_PURPOSES.length,
        nodeKeys,
      };
    },
    { timeout: 30_000 },
  );
}
