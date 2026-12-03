import type { Schemas } from '@qdrant/js-client-rest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ElsyncError } from '../common/elsync-error.js';
import {
  EMBEDDING_DIM,
  EXPERIENCE_COLLECTION,
  MemoryService,
  type ExperiencePointInput,
  type QdrantApi,
} from './memory.service.js';

const vector = (seed = 1): number[] =>
  Array.from({ length: EMBEDDING_DIM }, (_v, i) => ((i + seed) % 7) / 7);

const point: ExperiencePointInput = {
  id: '01937a5e-0001-7000-8000-000000000001',
  vector: vector(),
  payload: {
    namespace: 'routine:0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b',
    kind: 'routine_prompt',
    ref: { routineId: '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b' },
    title: 'Ч/б фото',
    text: 'Сделай ч/б копии фото из папки',
    success: true,
    lang: 'ru',
    created_at: '2026-11-29T10:00:00.000Z',
  },
};

function collectionInfo(
  overrides: {
    vectors?: unknown;
    m?: number;
    payload_m?: number;
    payloadSchema?: Record<string, unknown>;
  } = {},
) {
  return {
    status: 'green',
    optimizer_status: 'ok',
    segments_count: 1,
    config: {
      params: {
        vectors: overrides.vectors ?? { dense: { size: EMBEDDING_DIM, distance: 'Cosine' } },
      },
      hnsw_config: {
        m: overrides.m ?? 0,
        payload_m: overrides.payload_m ?? 16,
        ef_construct: 100,
        full_scan_threshold: 10_000,
      },
      optimizer_config: {},
    },
    payload_schema: overrides.payloadSchema ?? {},
  } as unknown as Schemas['CollectionInfo'];
}

function fakeClient() {
  return {
    collectionExists: vi.fn(async () => ({ exists: true })),
    createCollection: vi.fn(async () => true),
    getCollection: vi.fn(async () => collectionInfo()),
    updateCollection: vi.fn(async () => true),
    createPayloadIndex: vi.fn(async () => ({ operation_id: 1, status: 'completed' as const })),
    upsert: vi.fn(async () => ({ operation_id: 2, status: 'completed' as const })),
    query: vi.fn(async (): Promise<Schemas['QueryResponse']> => ({ points: [] })),
    scroll: vi.fn(async () => ({
      points: [] as Array<{ id: string | number; payload?: unknown }>,
    })),
  };
}

describe('MemoryService', () => {
  let client: ReturnType<typeof fakeClient>;
  let memory: MemoryService;

  beforeEach(() => {
    client = fakeClient();
    memory = new MemoryService(client as unknown as QdrantApi, EXPERIENCE_COLLECTION);
  });

  describe('ensureCollection', () => {
    it('создаёт коллекцию 768/Cosine с HNSW m=0, payload_m=16 и все payload-индексы', async () => {
      client.collectionExists.mockResolvedValueOnce({ exists: false });
      await memory.ensureCollection();

      expect(client.createCollection).toHaveBeenCalledWith(EXPERIENCE_COLLECTION, {
        vectors: { dense: { size: 768, distance: 'Cosine' } },
        hnsw_config: { m: 0, payload_m: 16 },
      });
      const indexes = client.createPayloadIndex.mock.calls.map((call) => (call as unknown[])[1]);
      expect(indexes).toContainEqual({
        field_name: 'tenant_id',
        field_schema: { type: 'keyword', is_tenant: true },
        wait: true,
      });
      expect(indexes.map((i) => (i as { field_name: string }).field_name).sort()).toEqual(
        [
          'account_id',
          'created_at',
          'device_id',
          'kind',
          'namespace',
          'success',
          'tenant_id',
        ].sort(),
      );
    });

    it('идемпотентна: существующую коллекцию с индексами не пересоздаёт', async () => {
      const keyword = { data_type: 'keyword', points: 0 };
      client.getCollection.mockResolvedValue(
        collectionInfo({
          payloadSchema: {
            tenant_id: { ...keyword, params: { type: 'keyword', is_tenant: true } },
            namespace: keyword,
            device_id: keyword,
            account_id: keyword,
            kind: keyword,
            success: { data_type: 'bool', points: 0 },
            created_at: { data_type: 'datetime', points: 0 },
          },
        }),
      );
      await memory.ensureCollection();
      await memory.ensureCollection();
      expect(client.createCollection).not.toHaveBeenCalled();
      expect(client.createPayloadIndex).not.toHaveBeenCalled();
      expect(client.updateCollection).not.toHaveBeenCalled();
    });

    it('гонка создания: «already exists» от параллельного инстанса не ошибка', async () => {
      client.collectionExists
        .mockResolvedValueOnce({ exists: false })
        .mockResolvedValueOnce({ exists: true });
      client.createCollection.mockRejectedValueOnce(
        new Error('Conflict: collection already exists'),
      );
      await expect(memory.ensureCollection()).resolves.toBeUndefined();
    });

    it('чинит HNSW-конфиг, если он отличается', async () => {
      client.getCollection.mockResolvedValue(collectionInfo({ m: 16, payload_m: 0 }));
      await memory.ensureCollection();
      expect(client.updateCollection).toHaveBeenCalledWith(EXPERIENCE_COLLECTION, {
        hnsw_config: { m: 0, payload_m: 16 },
      });
    });

    it.each([
      ['другая размерность', { vectors: { dense: { size: 384, distance: 'Cosine' } } }],
      ['другая метрика', { vectors: { dense: { size: 768, distance: 'Dot' } } }],
      ['безымянный вектор', { vectors: { size: 768, distance: 'Cosine' } }],
      [
        'tenant_id без is_tenant',
        {
          payloadSchema: {
            tenant_id: { data_type: 'keyword', points: 0, params: { type: 'keyword' } },
          },
        },
      ],
    ])('несовпадающая коллекция → MEMORY_COLLECTION_MISMATCH: %s', async (_name, overrides) => {
      client.getCollection.mockResolvedValue(collectionInfo(overrides));
      await expect(memory.ensureCollection()).rejects.toMatchObject({
        code: 'MEMORY_COLLECTION_MISMATCH',
      });
    });
  });

  describe('tenant_id принудителен', () => {
    it('search всегда фильтрует по tenant_id и добавляет только разрешённые фильтры', async () => {
      await memory.search({
        tenantId: 'owner',
        vector: vector(),
        kinds: ['routine_prompt', 'routine_architecture'],
        success: true,
        namespace: 'routine:x',
      });
      expect(client.query).toHaveBeenCalledWith(EXPERIENCE_COLLECTION, {
        query: vector(),
        using: 'dense',
        filter: {
          must: [
            { key: 'tenant_id', match: { value: 'owner' } },
            { key: 'namespace', match: { value: 'routine:x' } },
            { key: 'kind', match: { any: ['routine_prompt', 'routine_architecture'] } },
            { key: 'success', match: { value: true } },
          ],
        },
        limit: 5,
        score_threshold: 0.75,
        with_payload: true,
      });
    });

    it('search без tenantId — ошибка типа и рантайма, до обращения к Qdrant', async () => {
      // @ts-expect-error — tenantId обязателен на уровне типов (TenantScoped)
      const missing = memory.search({ vector: vector() });
      await expect(missing).rejects.toBeInstanceOf(ElsyncError);
      await expect(missing).rejects.toMatchObject({ code: 'MEMORY_TENANT_REQUIRED' });

      await expect(memory.search({ tenantId: '', vector: vector() })).rejects.toMatchObject({
        code: 'MEMORY_TENANT_REQUIRED',
      });
      expect(client.query).not.toHaveBeenCalled();
      expect(client.collectionExists).not.toHaveBeenCalled();
    });

    it('произвольный Qdrant-фильтр в запрос не пролезает', async () => {
      const smuggled = { tenantId: 'owner', vector: vector(), filter: { must: [] } };
      await expect(memory.search(smuggled)).rejects.toMatchObject({
        code: 'MEMORY_INVALID_REQUEST',
      });
      expect(client.query).not.toHaveBeenCalled();
    });

    it('upsert подставляет tenant_id из запроса', async () => {
      await memory.upsert({ tenantId: 'owner', points: [point] });
      expect(client.upsert).toHaveBeenCalledWith(EXPERIENCE_COLLECTION, {
        wait: true,
        points: [
          {
            id: point.id,
            vector: { dense: point.vector },
            payload: { ...point.payload, tenant_id: 'owner' },
          },
        ],
      });
    });

    it('upsert отклоняет чужой tenant_id в payload и запрос без tenantId', async () => {
      const foreign = { ...point, payload: { ...point.payload, tenant_id: 'other' } };
      await expect(memory.upsert({ tenantId: 'owner', points: [foreign] })).rejects.toMatchObject({
        code: 'MEMORY_INVALID_REQUEST',
      });
      // @ts-expect-error — tenantId обязателен на уровне типов
      await expect(memory.upsert({ points: [point] })).rejects.toMatchObject({
        code: 'MEMORY_TENANT_REQUIRED',
      });
      expect(client.upsert).not.toHaveBeenCalled();
    });

    it('точка другого tenant в ответе — MEMORY_TENANT_MISMATCH, а не тихий пропуск', async () => {
      client.query.mockResolvedValue({
        points: [
          {
            id: point.id,
            version: 1,
            score: 0.9,
            payload: { ...point.payload, tenant_id: 'other' },
          },
        ],
      });
      await expect(memory.search({ tenantId: 'owner', vector: vector() })).rejects.toMatchObject({
        code: 'MEMORY_TENANT_MISMATCH',
      });
    });
  });

  it('вектор не той размерности отклоняется', async () => {
    await expect(memory.search({ tenantId: 'owner', vector: [0.1, 0.2] })).rejects.toMatchObject({
      code: 'MEMORY_INVALID_REQUEST',
    });
  });

  it('ошибка подготовки коллекции не кэшируется: следующий вызов пробует снова', async () => {
    client.collectionExists.mockRejectedValueOnce(new Error('fetch failed'));
    await expect(memory.search({ tenantId: 'owner', vector: vector() })).rejects.toThrow(
      'fetch failed',
    );
    await expect(memory.search({ tenantId: 'owner', vector: vector() })).resolves.toEqual([]);
  });

  describe('health', () => {
    it('ok / degraded / down', async () => {
      expect(await memory.health(100)).toEqual({ status: 'ok' });
      client.collectionExists.mockResolvedValueOnce({ exists: false });
      expect((await memory.health(100)).status).toBe('degraded');
      client.collectionExists.mockRejectedValueOnce(
        new Error('connect ECONNREFUSED 127.0.0.1:6333'),
      );
      expect(await memory.health(100)).toEqual({
        status: 'down',
        message: 'connect ECONNREFUSED 127.0.0.1:6333',
      });
    });

    it('зависший Qdrant → down по таймауту', async () => {
      client.collectionExists.mockReturnValueOnce(new Promise(() => undefined));
      expect(await memory.health(20)).toMatchObject({
        status: 'down',
        message: expect.stringContaining('20 мс'),
      });
    });
  });

  describe('searchExperience', () => {
    it('переключается на текстовый scroll-fallback с фильтром tenant_id, если ai-worker отключён', async () => {
      client.scroll.mockResolvedValueOnce({
        points: [
          {
            id: point.id,
            payload: { ...point.payload, tenant_id: 'owner' },
          },
        ],
      });
      const res = await memory.searchExperience('owner', {
        query: 'фото',
        kinds: ['routine_prompt'],
        limit: 5,
      });
      expect(res.mode).toBe('fallback');
      expect(res.hits).toHaveLength(1);
      expect(res.hits[0]?.payload.title).toBe('Ч/б фото');

      client.scroll.mockResolvedValueOnce({
        points: [{ id: 'foreign', payload: { ...point.payload, tenant_id: 'other' } }],
      });
      await expect(
        memory.searchExperience('owner', { query: 'фото', limit: 5 }),
      ).rejects.toMatchObject({ code: 'MEMORY_TENANT_MISMATCH' });
    });
  });
});
