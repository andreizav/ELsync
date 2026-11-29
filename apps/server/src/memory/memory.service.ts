import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import type { QdrantClient, Schemas } from '@qdrant/js-client-rest';
import {
  AccountIdSchema,
  ExperienceKindSchema,
  ExperiencePayloadSchema,
  IdSchema,
  NamespaceSchema,
  TenantIdSchema,
  type ComponentHealth,
  type EmbedMode,
  type ExperienceKind,
  type ExperiencePayload,
  type ExperienceSearchQuery,
  type ExperienceSearchResponse,
} from '@elsync/shared';
import { z } from 'zod';
import { AiWorkerService } from '../ai-worker/ai-worker.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError, withTimeout } from '../common/timeout.js';

/** Коллекция опыта Фазы 1 (§7.1). Смена модели эмбеддингов = новая коллекция `_v2`. */
export const EXPERIENCE_COLLECTION = 'elsync_experience_v1';
/** Имя вектора в коллекции. */
export const EXPERIENCE_VECTOR = 'dense';
/** Размерность `intfloat/multilingual-e5-base` (ai-worker `/embed`). */
export const EMBEDDING_DIM = 768;

export const QDRANT_CLIENT = Symbol('QDRANT_CLIENT');
export const MEMORY_COLLECTION = Symbol('MEMORY_COLLECTION');

/** Используемая часть клиента Qdrant — наружу MemoryService клиента не отдаёт. */
export type QdrantApi = Pick<
  QdrantClient,
  | 'collectionExists'
  | 'createCollection'
  | 'getCollection'
  | 'updateCollection'
  | 'createPayloadIndex'
  | 'upsert'
  | 'query'
> &
  Partial<Pick<QdrantClient, 'scroll'>>;

/** HNSW строится по тенантам, а не глобально (§7.2). */
const HNSW_CONFIG = { m: 0, payload_m: 16 } as const;

type PayloadField = keyof ExperiencePayload;

/** Payload-индексы коллекции: `tenant_id` — tenant-индекс, по нему Qdrant группирует сегменты. */
const PAYLOAD_INDEXES: ReadonlyArray<{
  field: PayloadField;
  schema: Schemas['PayloadSchemaParams'];
}> = [
  { field: 'tenant_id', schema: { type: 'keyword', is_tenant: true } },
  { field: 'namespace', schema: { type: 'keyword' } },
  { field: 'device_id', schema: { type: 'keyword' } },
  { field: 'account_id', schema: { type: 'keyword' } },
  { field: 'kind', schema: { type: 'keyword' } },
  { field: 'success', schema: { type: 'bool' } },
  // ISO-строка; datetime-индекс Qdrant хранит её как epoch (§7.3).
  { field: 'created_at', schema: { type: 'datetime' } },
];

/** Поиск опыта по умолчанию: top-k = 5, score ≥ 0.75 (§7.3). */
export const DEFAULT_SEARCH_LIMIT = 5;
export const DEFAULT_SCORE_THRESHOLD = 0.75;

/** Любой запрос к памяти несёт tenant: вызов без `tenantId` не компилируется. */
export interface TenantScoped {
  readonly tenantId: string;
}

export interface ExperiencePointInput {
  /** UUID точки. */
  id: string;
  vector: readonly number[];
  /** `tenant_id` подставляет сервис из запроса — передать чужой нельзя. */
  payload: Omit<ExperiencePayload, 'tenant_id'>;
}

export interface ExperienceUpsertRequest extends TenantScoped {
  points: readonly ExperiencePointInput[];
}

/** Фильтры поверх обязательного `tenant_id`. Произвольный Qdrant-фильтр передать нельзя. */
export interface ExperienceSearchRequest extends TenantScoped {
  vector: readonly number[];
  limit?: number;
  scoreThreshold?: number;
  kinds?: readonly ExperienceKind[];
  success?: boolean;
  namespace?: string;
  deviceId?: string;
  accountId?: string;
}

export interface ExperienceHit {
  id: string;
  score: number;
  payload: ExperiencePayload;
}

const VectorSchema = z
  .array(z.number())
  .length(EMBEDDING_DIM, `вектор размерности ${EMBEDDING_DIM}`)
  .readonly();

const UpsertRequestSchema = z.strictObject({
  tenantId: TenantIdSchema,
  points: z
    .array(
      z.strictObject({
        id: IdSchema,
        vector: VectorSchema,
        payload: ExperiencePayloadSchema.omit({ tenant_id: true }),
      }),
    )
    .readonly(),
});

const SearchRequestSchema = z.strictObject({
  tenantId: TenantIdSchema,
  vector: VectorSchema,
  limit: z.int().min(1).max(100).optional(),
  scoreThreshold: z.number().min(-1).max(1).optional(),
  kinds: z.array(ExperienceKindSchema).readonly().optional(),
  success: z.boolean().optional(),
  namespace: NamespaceSchema.optional(),
  deviceId: IdSchema.optional(),
  accountId: AccountIdSchema.optional(),
});

/**
 * Память опыта в Qdrant (§7). Фильтр `tenant_id` принудителен: на уровне типов (`TenantScoped`)
 * и в рантайме (запрос без валидного tenantId → `MEMORY_TENANT_REQUIRED` до любого обращения к Qdrant).
 */
@Injectable()
export class MemoryService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MemoryService.name);
  private readyPromise: Promise<void> | undefined;

  constructor(
    @Inject(QDRANT_CLIENT) private readonly client: QdrantApi,
    @Inject(MEMORY_COLLECTION) readonly collection: string,
    @Optional() private readonly aiWorker?: AiWorkerService,
  ) {}

  /** Коллекция создаётся в фоне: недоступный Qdrant не мешает старту сервера (видно в /health). */
  onApplicationBootstrap(): void {
    this.ready().catch((error: unknown) => {
      this.logger.warn(
        `Qdrant: коллекция ${this.collection} не подготовлена — ${describeError(error)}`,
      );
    });
  }

  /**
   * Идемпотентно создаёт коллекцию (768, Cosine, HNSW m=0/payload_m=16) и payload-индексы.
   * Существующую коллекцию с другим вектором не трогает — `MEMORY_COLLECTION_MISMATCH`.
   */
  async ensureCollection(): Promise<void> {
    const { exists } = await this.client.collectionExists(this.collection);
    if (!exists) {
      try {
        await this.client.createCollection(this.collection, {
          vectors: { [EXPERIENCE_VECTOR]: { size: EMBEDDING_DIM, distance: 'Cosine' } },
          hnsw_config: HNSW_CONFIG,
        });
      } catch (error) {
        // Гонка с параллельным инстансом (основной сервер и превью стартуют одновременно).
        const { exists: createdMeanwhile } = await this.client.collectionExists(this.collection);
        if (!createdMeanwhile) throw error;
      }
    }

    const info = await this.client.getCollection(this.collection);
    this.assertVectorConfig(info);
    const hnsw = info.config.hnsw_config;
    if (hnsw.m !== HNSW_CONFIG.m || hnsw.payload_m !== HNSW_CONFIG.payload_m) {
      await this.client.updateCollection(this.collection, { hnsw_config: HNSW_CONFIG });
    }

    for (const index of PAYLOAD_INDEXES) {
      const existing = info.payload_schema[index.field];
      if (!existing) {
        await this.client.createPayloadIndex(this.collection, {
          field_name: index.field,
          field_schema: index.schema,
          wait: true,
        });
        continue;
      }
      const tenantFlagLost = index.field === 'tenant_id' && !isTenantIndex(existing.params);
      if (existing.data_type !== index.schema.type || tenantFlagLost) {
        throw new ElsyncError(
          'MEMORY_COLLECTION_MISMATCH',
          `Индекс ${index.field} коллекции ${this.collection} не соответствует §7.2`,
          {
            field: index.field,
            expected: index.schema,
            actual: { dataType: existing.data_type, params: existing.params },
          },
        );
      }
    }
  }

  async upsert(request: ExperienceUpsertRequest): Promise<void> {
    const req = parseRequest(UpsertRequestSchema, request);
    if (req.points.length === 0) return;
    await this.ready();
    await this.client.upsert(this.collection, {
      wait: true,
      points: req.points.map((point) => ({
        id: point.id,
        vector: { [EXPERIENCE_VECTOR]: [...point.vector] },
        payload: { ...point.payload, tenant_id: req.tenantId } satisfies ExperiencePayload,
      })),
    });
  }

  async embedTexts(texts: readonly string[], mode: EmbedMode): Promise<number[][]> {
    if (!this.aiWorker) {
      throw new ElsyncError(
        'AI_WORKER_UNAVAILABLE',
        'Сервис ai-worker не подключён к MemoryService',
        undefined,
        { status: 503 },
      );
    }
    return this.aiWorker.embed(texts, mode);
  }

  async upsertTexts(request: {
    tenantId: string;
    items: ReadonlyArray<{
      id: string;
      text: string;
      payload: Omit<ExperiencePayload, 'tenant_id'>;
    }>;
  }): Promise<void> {
    TenantIdSchema.parse(request.tenantId);
    if (request.items.length === 0) return;
    const vectors = await this.embedTexts(
      request.items.map((item) => item.text),
      'passage',
    );
    await this.upsert({
      tenantId: request.tenantId,
      points: request.items.map((item, idx) => ({
        id: item.id,
        vector: vectors[idx] ?? [],
        payload: item.payload,
      })),
    });
  }

  async searchByText(
    request: Omit<ExperienceSearchRequest, 'vector'> & { query: string },
  ): Promise<ExperienceHit[]> {
    TenantIdSchema.parse(request.tenantId);
    const vectors = await this.embedTexts([request.query], 'query');
    const vector = vectors[0];
    if (!vector) {
      throw new ElsyncError('EMBEDDING_EMPTY', 'ai-worker не вернул вектор для запроса');
    }
    const { query: _query, ...rest } = request;
    return this.search({ ...rest, vector });
  }

  /**
   * Поиск похожего опыта для UI (§14.3, §18): векторный поиск через ai-worker,
   * с безопасным fallback на текстовый скан в рамках `tenant_id`, если ai-worker отключён.
   */
  async searchExperience(
    tenantId: string,
    query: ExperienceSearchQuery,
  ): Promise<ExperienceSearchResponse> {
    TenantIdSchema.parse(tenantId);
    const kinds =
      query.kinds === undefined
        ? undefined
        : Array.isArray(query.kinds)
          ? query.kinds
          : [query.kinds];

    try {
      const hits = await this.searchByText({
        tenantId,
        query: query.query,
        ...(kinds && kinds.length > 0 && { kinds }),
        success: true,
        limit: query.limit,
      });
      return { hits, mode: 'vector' };
    } catch (error) {
      if (error instanceof ElsyncError && error.code === 'MEMORY_TENANT_MISMATCH') {
        throw error;
      }
      if (!this.client.scroll) {
        return { hits: [], mode: 'fallback' };
      }
      await this.ready();
      const scrolled = await this.client.scroll(this.collection, {
        filter: buildFilter({
          tenantId,
          vector: [],
          ...(kinds && kinds.length > 0 && { kinds }),
          success: true,
        }),
        limit: 50,
        with_payload: true,
        with_vector: false,
      });
      const terms = query.query
        .toLowerCase()
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);
      const hits: ExperienceHit[] = [];
      for (const point of scrolled.points) {
        const parsed = ExperiencePayloadSchema.safeParse(point.payload);
        if (!parsed.success) continue;
        if (parsed.data.tenant_id !== tenantId) {
          throw new ElsyncError(
            'MEMORY_TENANT_MISMATCH',
            `Qdrant вернул точку другого tenant (${String(point.id)})`,
          );
        }
        const haystack =
          `${parsed.data.title} ${parsed.data.text} ${parsed.data.graph_summary ?? ''}`.toLowerCase();
        const matched =
          terms.length === 0 ? 1 : terms.filter((term) => haystack.includes(term)).length;
        if (matched === 0) continue;
        hits.push({
          id: String(point.id),
          score: terms.length === 0 ? 1 : matched / terms.length,
          payload: parsed.data,
        });
      }
      hits.sort((a, b) => b.score - a.score);
      return { hits: hits.slice(0, query.limit), mode: 'fallback' };
    }
  }

  async search(request: ExperienceSearchRequest): Promise<ExperienceHit[]> {
    const req = parseRequest(SearchRequestSchema, request);
    await this.ready();
    const response = await this.client.query(this.collection, {
      query: [...req.vector],
      using: EXPERIENCE_VECTOR,
      filter: buildFilter(req),
      limit: req.limit ?? DEFAULT_SEARCH_LIMIT,
      score_threshold: req.scoreThreshold ?? DEFAULT_SCORE_THRESHOLD,
      with_payload: true,
    });
    return response.points.map((point) => {
      const parsed = ExperiencePayloadSchema.safeParse(point.payload);
      if (!parsed.success) {
        throw new ElsyncError(
          'MEMORY_INVALID_POINT',
          `Точка ${String(point.id)} не соответствует §7.3`,
          {
            issues: parsed.error.issues.map((issue) => issue.path.join('.')),
          },
        );
      }
      // Защита в глубину: фильтр уже ограничил tenant, но чужая точка в ответе — инцидент, а не «пропуск».
      if (parsed.data.tenant_id !== req.tenantId) {
        throw new ElsyncError(
          'MEMORY_TENANT_MISMATCH',
          `Qdrant вернул точку другого tenant (${String(point.id)})`,
        );
      }
      return { id: String(point.id), score: point.score, payload: parsed.data };
    });
  }

  /** Компонент `qdrant` для `GET /health`. */
  async health(timeoutMs: number): Promise<ComponentHealth> {
    try {
      const { exists } = await withTimeout(
        this.client.collectionExists(this.collection),
        timeoutMs,
        'Qdrant',
      );
      return exists
        ? { status: 'ok' }
        : { status: 'degraded', message: `коллекция ${this.collection} не создана` };
    } catch (error) {
      return { status: 'down', message: describeError(error) };
    }
  }

  private ready(): Promise<void> {
    this.readyPromise ??= this.ensureCollection().catch((error: unknown) => {
      this.readyPromise = undefined; // следующая операция попробует снова
      throw error;
    });
    return this.readyPromise;
  }

  private assertVectorConfig(info: Schemas['CollectionInfo']): void {
    const vectors = info.config.params.vectors as
      Record<string, Schemas['VectorParams'] | undefined> | undefined;
    const dense = vectors?.[EXPERIENCE_VECTOR];
    if (dense?.size !== EMBEDDING_DIM || dense.distance !== 'Cosine') {
      throw new ElsyncError(
        'MEMORY_COLLECTION_MISMATCH',
        `Коллекция ${this.collection} уже существует с другим вектором; нужна новая версия коллекции (§7.1)`,
        {
          expected: { [EXPERIENCE_VECTOR]: { size: EMBEDDING_DIM, distance: 'Cosine' } },
          actual: vectors ?? null,
        },
      );
    }
  }
}

type SearchRequest = z.infer<typeof SearchRequestSchema>;

function buildFilter(req: SearchRequest): Schemas['Filter'] {
  const must: Schemas['FieldCondition'][] = [{ key: 'tenant_id', match: { value: req.tenantId } }];
  if (req.namespace !== undefined) must.push({ key: 'namespace', match: { value: req.namespace } });
  if (req.deviceId !== undefined) must.push({ key: 'device_id', match: { value: req.deviceId } });
  if (req.accountId !== undefined)
    must.push({ key: 'account_id', match: { value: req.accountId } });
  if (req.kinds !== undefined && req.kinds.length > 0)
    must.push({ key: 'kind', match: { any: [...req.kinds] } });
  if (req.success !== undefined) must.push({ key: 'success', match: { value: req.success } });
  return { must };
}

function isTenantIndex(params: Schemas['PayloadIndexInfo']['params']): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'is_tenant' in params &&
    params.is_tenant === true
  );
}

/** tenantId проверяется первым и отдельным кодом ошибки: это нарушение инварианта, а не опечатка. */
function parseRequest<S extends z.ZodType>(schema: S, request: unknown): z.infer<S> {
  const tenant = TenantIdSchema.safeParse(
    (request as { tenantId?: unknown } | null | undefined)?.tenantId,
  );
  if (!tenant.success) {
    throw new ElsyncError('MEMORY_TENANT_REQUIRED', 'Запрос к памяти без tenantId запрещён (§7.2)');
  }
  const parsed = schema.safeParse(request);
  if (!parsed.success) {
    throw new ElsyncError('MEMORY_INVALID_REQUEST', 'Некорректный запрос к памяти', {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
