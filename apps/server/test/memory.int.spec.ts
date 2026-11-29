import { randomBytes, randomUUID } from 'node:crypto';
import { QdrantClient } from '@qdrant/js-client-rest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ElsyncError } from '../src/common/elsync-error.js';
import {
  EMBEDDING_DIM,
  MemoryService,
  type ExperiencePointInput,
} from '../src/memory/memory.service.js';

/**
 * Детерминированный нормированный вектор: одинаковый seed → косинус 1, разные seed (1..7) →
 * косинус ≈ 0.02 (единицы в непересекающихся позициях, остальное — малый фон).
 */
function vector(seed: number): number[] {
  const raw = Array.from({ length: EMBEDDING_DIM }, (_v, i) => (i % 8 === seed % 8 ? 1 : 0.01));
  const norm = Math.hypot(...raw);
  return raw.map((x) => x / norm);
}

function point(title: string, seed: number): ExperiencePointInput {
  return {
    id: randomUUID(),
    vector: vector(seed),
    payload: {
      namespace: 'routine:shared',
      kind: 'routine_prompt',
      ref: {},
      title,
      text: `Промпт: ${title}`,
      success: true,
      lang: 'ru',
      created_at: new Date().toISOString(),
    },
  };
}

describe('MemoryService на реальном Qdrant', () => {
  // Временная коллекция с той же конфигурацией, что и elsync_experience_v1.
  const collection = `elsync_experience_v1_it_${Date.now()}_${randomBytes(3).toString('hex')}`;
  const client = new QdrantClient({
    url: inject('qdrantUrl'),
    apiKey: inject('qdrantApiKey') || undefined,
    checkCompatibility: false,
  });
  const memory = new MemoryService(client, collection);

  const a1 = point('A: ч/б фото', 1);
  const a2 = point('A: переименовать файлы', 2);
  const b1 = point('B: ч/б фото', 1); // тот же вектор, что у a1, но другой tenant

  beforeAll(async () => {
    await memory.ensureCollection();
    await memory.ensureCollection(); // идемпотентно
    await memory.upsert({ tenantId: 'tenant-a', points: [a1, a2] });
    await memory.upsert({ tenantId: 'tenant-b', points: [b1] });
  });

  afterAll(async () => {
    await client.deleteCollection(collection);
  });

  it('коллекция: dense 768/Cosine, HNSW m=0 payload_m=16, tenant_id — keyword с is_tenant', async () => {
    const info = await client.getCollection(collection);
    expect(info.config.params.vectors).toMatchObject({ dense: { size: 768, distance: 'Cosine' } });
    expect(info.config.hnsw_config).toMatchObject({ m: 0, payload_m: 16 });
    expect(info.payload_schema['tenant_id']).toMatchObject({
      data_type: 'keyword',
      params: { is_tenant: true },
    });
    expect(
      Object.fromEntries(
        Object.entries(info.payload_schema).map(([field, index]) => [field, index?.data_type]),
      ),
    ).toEqual({
      tenant_id: 'keyword',
      namespace: 'keyword',
      device_id: 'keyword',
      account_id: 'keyword',
      kind: 'keyword',
      success: 'bool',
      created_at: 'datetime',
    });
    expect(await memory.health(2_000)).toEqual({ status: 'ok' });
  });

  it('точки двух tenant не видны друг другу', async () => {
    const forA = await memory.search({
      tenantId: 'tenant-a',
      vector: vector(1),
      scoreThreshold: 0,
    });
    expect(forA.map((hit) => hit.id).sort()).toEqual([a1.id, a2.id].sort());
    expect(forA[0]).toMatchObject({
      id: a1.id,
      payload: { tenant_id: 'tenant-a', title: a1.payload.title },
    });
    expect(forA[0]?.score).toBeCloseTo(1, 5);

    const forB = await memory.search({
      tenantId: 'tenant-b',
      vector: vector(1),
      scoreThreshold: 0,
    });
    expect(forB.map((hit) => hit.id)).toEqual([b1.id]);

    expect(
      await memory.search({ tenantId: 'tenant-c', vector: vector(1), scoreThreshold: 0 }),
    ).toEqual([]);
  });

  it('порог score ≥ 0.75 по умолчанию отсекает непохожие точки', async () => {
    const hits = await memory.search({ tenantId: 'tenant-a', vector: vector(1) });
    expect(hits.map((hit) => hit.id)).toEqual([a1.id]);
  });

  it('поиск без tenant — ошибка типа и рантайма', async () => {
    // @ts-expect-error — tenantId обязателен на уровне типов
    const missing = memory.search({ vector: vector(1) });
    await expect(missing).rejects.toBeInstanceOf(ElsyncError);
    await expect(missing).rejects.toMatchObject({ code: 'MEMORY_TENANT_REQUIRED' });
  });
});
