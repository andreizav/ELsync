import type { QdrantClient } from '@qdrant/js-client-rest';
import { DEFAULT_TENANT_ID } from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import type { CryptoService } from '../secrets/crypto.service.js';
import { LOCAL_OWNER_USER_ID } from './seed-database.js';

/** Tenant V1/V2 (до 🔒 V3-05). */
export const LEGACY_TENANT_ID = 'local';

/** Коллекции Qdrant, где есть `tenant_id` (spec §9.1); отсутствующие пропускаются. */
export const TENANT_QDRANT_COLLECTIONS = ['elsync_experience_v1', 'elsync_rag_v1'] as const;

/**
 * Уникальные ключи с `tenant_id` (кроме PK; NULL не конфликтует — как в уникальном индексе PostgreSQL): при переносе строк `local → owner` в уже
 * существующий `owner` (создан seed'ом) дубль `owner` с тем же ключом удаляется — он сидирован
 * и не содержит пользовательских данных. Если на него ссылаются (FK RESTRICT) — транзакция падает.
 */
const TENANT_UNIQUE_KEYS: ReadonlyArray<{ table: string; columns: readonly string[] }> = [
  { table: 'users', columns: ['email'] },
  { table: 'folders', columns: ['parent_id', 'name'] },
  { table: 'workflows', columns: ['slug'] },
  { table: 'node_definitions', columns: ['key', 'version'] },
  { table: 'dedup_entries', columns: ['namespace', 'dedup_key'] },
  { table: 'secrets', columns: ['name'] },
  { table: 'setting_definitions', columns: ['key'] },
  { table: 'model_profiles', columns: ['purpose'] },
  { table: 'oauth_connections', columns: ['provider', 'account_email'] },
];

export interface TenantMigrateOwnerOptions {
  dryRun?: boolean;
  qdrant?: QdrantClient;
  from?: string;
  to?: string;
  /** Коллекции Qdrant (по умолчанию `TENANT_QDRANT_COLLECTIONS`). */
  collections?: readonly string[];
}

export interface TenantMigrateOwnerResult {
  /** `noop` — tenant `local` уже отсутствует (повторный запуск). */
  mode: 'noop' | 'rename' | 'merge';
  dryRun: boolean;
  /** Строк со старым tenant по таблицам (до переноса). */
  rows: Record<string, number>;
  secretsReencrypted: number;
  /** Сидированные дубли в `owner`, удалённые перед переносом (режим merge). */
  conflictsDropped: number;
  runOriginsUpdated: number;
  snapshotOriginsUpdated: number;
  /** Точек Qdrant по коллекциям с `tenant_id = local`; `null` — Qdrant не передан. */
  qdrantPoints: Record<string, number> | null;
}

interface TenantFk {
  table: string;
  column: string;
}

function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new ElsyncError('TENANT_MIGRATION_FAILED', `Недопустимое имя ${name}`, { name });
  }
  return `"${name}"`;
}

/** Все колонки, ссылающиеся на `tenants.id` (36 FK `*_tenant_id_fkey`, ON UPDATE CASCADE). */
async function tenantForeignKeys(tx: Prisma.TransactionClient): Promise<TenantFk[]> {
  return tx.$queryRaw<TenantFk[]>`
    SELECT c.conrelid::regclass::text AS "table", a.attname AS "column"
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = 'public.tenants'::regclass
    ORDER BY 1`;
}

/**
 * `tenant:migrate-owner` (spec §8.3, 🔒 V3-05): переносит все данные `local → owner` в ОДНОЙ
 * транзакции PostgreSQL. Секреты перешифровываются через `CryptoService` (AAD содержит tenantId),
 * чистый SQL для них не используется. Идемпотентно: без tenant `local` — no-op.
 *
 * Режимы: `rename` — `owner` ещё нет, `UPDATE tenants SET id` каскадом (ON UPDATE CASCADE) меняет
 * `tenant_id` во всех таблицах; `merge` — `owner` уже создан seed'ом: сидированные дубли `owner`
 * удаляются, строки `local` переносятся, `tenants('local')` удаляется.
 * Значения секретов не логируются и не возвращаются — только счётчики.
 */
export async function migrateTenantToOwner(
  prisma: PrismaClient,
  crypto: CryptoService,
  options: TenantMigrateOwnerOptions = {},
): Promise<TenantMigrateOwnerResult> {
  const from = options.from ?? LEGACY_TENANT_ID;
  const to = options.to ?? DEFAULT_TENANT_ID;
  const dryRun = options.dryRun ?? false;

  const dbResult = await prisma.$transaction(
    async (tx) => {
      const legacy = await tx.tenant.findUnique({ where: { id: from } });
      const result: TenantMigrateOwnerResult = {
        mode: 'noop',
        dryRun,
        rows: {},
        secretsReencrypted: 0,
        conflictsDropped: 0,
        runOriginsUpdated: 0,
        snapshotOriginsUpdated: 0,
        qdrantPoints: null,
      };
      if (!legacy) return result;

      const target = await tx.tenant.findUnique({ where: { id: to } });
      result.mode = target ? 'merge' : 'rename';

      const fks = await tenantForeignKeys(tx);
      for (const fk of fks) {
        const [row] = await tx.$queryRawUnsafe<Array<{ n: bigint }>>(
          `SELECT count(*)::bigint AS n FROM ${ident(fk.table)} WHERE ${ident(fk.column)} = $1`,
          from,
        );
        result.rows[fk.table] = Number(row?.n ?? 0n);
      }

      // 1. Расшифровка ВСЕХ секретов со старым AAD до любых изменений: ошибка → откат целиком.
      const secrets = await tx.secret.findMany({ where: { tenantId: from } });
      const reencrypted = secrets.map((row) => {
        const plain = crypto.decrypt(row, { tenantId: from, secretId: row.id });
        return { id: row.id, encrypted: crypto.encrypt(plain, { tenantId: to, secretId: row.id }) };
      });
      result.secretsReencrypted = reencrypted.length;

      if (target) {
        for (const { table, columns } of TENANT_UNIQUE_KEYS) {
          const match = columns.map((c) => `o.${ident(c)} = l.${ident(c)}`).join(' AND ');
          const sql = dryRun
            ? `SELECT count(*)::bigint AS n FROM ${ident(table)} o WHERE o.tenant_id = $2 AND EXISTS (SELECT 1 FROM ${ident(table)} l WHERE l.tenant_id = $1 AND ${match})`
            : `WITH d AS (DELETE FROM ${ident(table)} o WHERE o.tenant_id = $2 AND EXISTS (SELECT 1 FROM ${ident(table)} l WHERE l.tenant_id = $1 AND ${match}) RETURNING 1) SELECT count(*)::bigint AS n FROM d`;
          const [row] = await tx.$queryRawUnsafe<Array<{ n: bigint }>>(sql, from, to);
          result.conflictsDropped += Number(row?.n ?? 0n);
        }
      }

      const [runs] = await tx.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM workflow_runs
        WHERE tenant_id = ${from} AND origin->>'tenantId' = ${from}`;
      result.runOriginsUpdated = Number(runs?.n ?? 0n);
      const [snaps] = await tx.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*)::bigint AS n FROM execution_snapshots
        WHERE tenant_id = ${from} AND payload->'origin'->>'tenantId' = ${from}`;
      result.snapshotOriginsUpdated = Number(snaps?.n ?? 0n);

      if (dryRun) return result;

      // 2. JSON: OriginContext запусков и снапшотов шагов.
      await tx.$executeRaw`
        UPDATE workflow_runs SET origin = jsonb_set(origin::jsonb, '{tenantId}', to_jsonb(${to}::text))
        WHERE tenant_id = ${from} AND origin->>'tenantId' = ${from}`;
      await tx.$executeRaw`
        UPDATE execution_snapshots
        SET payload = jsonb_set(payload::jsonb, '{origin,tenantId}', to_jsonb(${to}::text))
        WHERE tenant_id = ${from} AND payload->'origin'->>'tenantId' = ${from}`;

      // 3. tenant_id во всех таблицах.
      if (target) {
        for (const fk of fks) {
          await tx.$executeRawUnsafe(
            `UPDATE ${ident(fk.table)} SET ${ident(fk.column)} = $2 WHERE ${ident(fk.column)} = $1`,
            from,
            to,
          );
        }
        await tx.tenant.delete({ where: { id: from } });
      } else {
        // ON UPDATE CASCADE во всех *_tenant_id_fkey.
        await tx.$executeRaw`UPDATE tenants SET id = ${to}, name = 'Owner' WHERE id = ${from}`;
      }

      // 4. Новые шифротексты с AAD `owner:<id>:<kv>` (новый IV).
      for (const { id, encrypted } of reencrypted) {
        await tx.secret.update({
          where: { id },
          data: {
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            authTag: encrypted.authTag,
            keyVersion: encrypted.keyVersion,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          tenantId: to,
          // Системная операция от имени владельца (журнал требует актора).
          actorUserId: LOCAL_OWNER_USER_ID,
          action: 'tenant.migrate_owner',
          target: `tenant:${to}`,
          details: {
            from,
            to,
            mode: result.mode,
            rows: result.rows,
            secretsReencrypted: result.secretsReencrypted,
            conflictsDropped: result.conflictsDropped,
            runOriginsUpdated: result.runOriginsUpdated,
            snapshotOriginsUpdated: result.snapshotOriginsUpdated,
          },
        },
      });
      return result;
    },
    { timeout: 120_000 },
  );

  if (options.qdrant) {
    dbResult.qdrantPoints = await migrateQdrantTenant(
      options.qdrant,
      from,
      to,
      dryRun,
      options.collections ?? TENANT_QDRANT_COLLECTIONS,
    );
  }
  return dbResult;
}

/** Qdrant: `set_payload { tenant_id: owner }` по фильтру `tenant_id = local` (идемпотентно). */
export async function migrateQdrantTenant(
  qdrant: QdrantClient,
  from: string,
  to: string,
  dryRun: boolean,
  collections: readonly string[] = TENANT_QDRANT_COLLECTIONS,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const filter = { must: [{ key: 'tenant_id', match: { value: from } }] };
  for (const collection of collections) {
    const exists = await qdrant.collectionExists(collection);
    if (!exists.exists) continue;
    const { count } = await qdrant.count(collection, { filter, exact: true });
    counts[collection] = count;
    if (!dryRun && count > 0) {
      await qdrant.setPayload(collection, { payload: { tenant_id: to }, filter, wait: true });
    }
  }
  return counts;
}
