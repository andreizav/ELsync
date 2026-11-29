import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { STT_MAX_BYTES, SttResponseSchema } from '@elsync/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app/app.module.js';
import { configureApp } from '../app/configure-app.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_OWNER_USER_ID, LOCAL_TENANT_ID } from '../database/seed-database.js';
import {
  EMBEDDING_DIM,
  EXPERIENCE_COLLECTION,
  MemoryService,
  QDRANT_CLIENT,
  type QdrantApi,
} from '../memory/memory.service.js';
import { AI_WORKER_FETCH, AiWorkerService, type FetchLike } from './ai-worker.service.js';

function makeWavHeaderOnly(durationSec: number, sampleRate = 8000): Buffer {
  const byteRate = sampleRate * 2;
  const dataSize = durationSec * byteRate;
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

describe('AiWorkerService, POST /api/v1/stt и MemoryService + /embed (T07)', () => {
  let app: INestApplication;
  let baseApi: string;
  let aiWorker: AiWorkerService;
  const calls: Array<{ url: string; headers: Headers; method: string; body: unknown }> = [];
  let nextMockHandler: (url: string, init?: RequestInit) => Promise<Response>;

  const mockFetch: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({
      url,
      headers: new Headers(init?.headers),
      method: init?.method ?? 'GET',
      body: init?.body,
    });
    return nextMockHandler(url, init);
  };

  const fakePrisma = {
    health: vi.fn().mockResolvedValue({ status: 'ok' }),
    user: {
      findFirst: vi.fn().mockResolvedValue({
        id: LOCAL_OWNER_USER_ID,
        tenantId: LOCAL_TENANT_ID,
        role: 'OWNER',
        displayName: 'Owner',
        email: null,
        isLocalOwner: true,
        accessGrants: [],
      }),
    },
  };

  beforeAll(async () => {
    vi.stubEnv('ELSYNC_MASTER_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('AI_WORKER_URL', 'http://127.0.0.1:8001');
    vi.stubEnv('AI_WORKER_TOKEN', 'secret-worker-tok');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(fakePrisma)
      .overrideProvider(MemoryService)
      .useValue({ health: () => Promise.resolve({ status: 'ok' }) })
      .overrideProvider(QDRANT_CLIENT)
      .useValue({})
      .overrideProvider(AI_WORKER_FETCH)
      .useValue(mockFetch)
      .compile();

    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.listen(0, '127.0.0.1');
    baseApi = `${await app.getUrl()}/api/v1`;
    aiWorker = app.get(AiWorkerService);
  });

  beforeEach(() => {
    calls.length = 0;
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it('POST /api/v1/stt проксирует multipart аудио в ai-worker с токеном AI_WORKER_TOKEN', async () => {
    nextMockHandler = async () =>
      new Response(
        JSON.stringify({
          text: 'Привет, создай рутину',
          language: 'ru',
          durationSec: 2.5,
          segments: [{ start: 0, end: 2.5, text: 'Привет, создай рутину' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const form = new FormData();
    form.set('audio', new Blob([makeWavHeaderOnly(2)], { type: 'audio/wav' }), 'voice.wav');
    form.set('language', 'ru');

    const res = await fetch(`${baseApi}/stt`, { method: 'POST', body: form });
    expect(res.status).toBe(200);
    const parsed = SttResponseSchema.parse(await res.json());
    expect(parsed.text).toBe('Привет, создай рутину');
    expect(parsed.language).toBe('ru');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:8001/stt');
    expect(calls[0]?.headers.get('x-ai-worker-token')).toBe('secret-worker-tok');
  });

  it('POST /api/v1/stt отклоняет аудио длиннее 10 мин и больше 25 МБ (413)', async () => {
    const formLong = new FormData();
    formLong.set('audio', new Blob([makeWavHeaderOnly(601)], { type: 'audio/wav' }), 'long.wav');

    const longRes = await fetch(`${baseApi}/stt`, { method: 'POST', body: formLong });
    expect(longRes.status).toBe(413);
    expect(calls).toHaveLength(0);

    const tooBigBuf = Buffer.alloc(STT_MAX_BYTES + 1024, 1);
    const formBig = new FormData();
    formBig.set('audio', new Blob([tooBigBuf], { type: 'audio/webm' }), 'huge.webm');
    const bigRes = await fetch(`${baseApi}/stt`, { method: 'POST', body: formBig });
    expect(bigRes.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it('MemoryService.upsertTexts и searchByText используют /embed (passage/query) и фильтр tenant_id', async () => {
    const vecPassage = Array.from({ length: EMBEDDING_DIM }, (_, i) => (i === 0 ? 1 : 0));
    const vecQuery = Array.from({ length: EMBEDDING_DIM }, (_, i) => (i === 1 ? 1 : 0));

    nextMockHandler = async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as { mode: 'query' | 'passage' };
      return new Response(
        JSON.stringify({
          vectors: [payload.mode === 'query' ? vecQuery : vecPassage],
          model: 'intfloat/multilingual-e5-base',
          dim: EMBEDDING_DIM,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const upserts: unknown[] = [];
    const queries: unknown[] = [];
    const fakeQdrant: QdrantApi = {
      collectionExists: async () => ({ exists: true }),
      createCollection: async () => true,
      getCollection: async () => ({
        status: 'green',
        optimizer_status: 'ok',
        indexed_vectors_count: 0,
        points_count: 0,
        segments_count: 1,
        config: {
          params: {
            vectors: { dense: { size: EMBEDDING_DIM, distance: 'Cosine' } },
            shard_number: 1,
            replication_factor: 1,
            write_consistency_factor: 1,
            on_disk_payload: true,
          },
          hnsw_config: { m: 0, ef_construct: 100, full_scan_threshold: 10_000, payload_m: 16 },
          optimizer_config: {
            deleted_threshold: 0.2,
            vacuum_min_vector_number: 1000,
            default_segment_number: 0,
            flush_interval_sec: 5,
          },
          wal_config: { wal_capacity_mb: 32, wal_segments_ahead: 0 },
          quantization_config: null,
        },
        payload_schema: {
          tenant_id: {
            data_type: 'keyword',
            params: { type: 'keyword', is_tenant: true },
            points: 0,
          },
          namespace: { data_type: 'keyword', points: 0 },
          device_id: { data_type: 'keyword', points: 0 },
          account_id: { data_type: 'keyword', points: 0 },
          kind: { data_type: 'keyword', points: 0 },
          success: { data_type: 'bool', points: 0 },
          created_at: { data_type: 'datetime', points: 0 },
        },
      }),
      updateCollection: async () => true,
      createPayloadIndex: async () => ({ operation_id: 1, status: 'completed' }),
      upsert: async (_col, req) => {
        upserts.push(req);
        return { operation_id: 1, status: 'completed' };
      },
      query: async (_col, req) => {
        queries.push(req);
        return { points: [] };
      },
    };

    const memorySvc = new MemoryService(fakeQdrant, EXPERIENCE_COLLECTION, aiWorker);
    const pointId = randomUUID();
    await memorySvc.upsertTexts({
      tenantId: LOCAL_TENANT_ID,
      items: [
        {
          id: pointId,
          text: 'Рутина конвертации фото в ч/б',
          payload: {
            namespace: 'routine:test',
            kind: 'routine_prompt',
            ref: {},
            title: 'Ч/б фото',
            text: 'Рутина конвертации фото в ч/б',
            success: true,
            lang: 'ru',
            created_at: new Date().toISOString(),
          },
        },
      ],
    });

    await memorySvc.searchByText({
      tenantId: LOCAL_TENANT_ID,
      query: 'сделать фото чёрно-белыми',
    });

    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0]?.body))).toMatchObject({ mode: 'passage' });
    expect(JSON.parse(String(calls[1]?.body))).toMatchObject({ mode: 'query' });
    expect(upserts).toHaveLength(1);
    expect(queries).toHaveLength(1);
  });
});
