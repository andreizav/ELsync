import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import {
  ARTIFACT_PATH_FORBIDDEN,
  ActionInvokeRequestSchema,
  ElementInvokeRequestSchema,
  ElementKeySchema,
  ElementsQuerySchema,
  NodeKindSchema,
  SemverSchema,
  elementKindFromNodeKind,
  fromLegacyPayload,
  nodeCatalogItemFromElement,
  type ActionInvokeResponse,
  type ElementCatalogItem,
  type ElementInvokeInput,
  type ElementInvokeRequest,
  type ElementInvokeResponse,
  type ElementsQuery,
  type NodeCatalogItem,
} from '@elsync/shared';
import { z } from 'zod';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { DeprecatedRouteInterceptor } from '../common/deprecated-route.interceptor.js';
import { ElsyncError } from '../common/elsync-error.js';
import { ZodValidationPipe, zodIssues } from '../common/zod-validation.pipe.js';
import { NodeInvoker } from './node-invoker.service.js';
import { NodeRegistry } from './node-registry.service.js';

const keyPipe = new ZodValidationPipe(ElementKeySchema);
const versionPipe = new ZodValidationPipe(SemverSchema);

/** Фильтр каталога V3: вид `TRIGGER | ACTION | DESTINATION`, статус. */
export const NodesQuerySchema = z.strictObject({
  kind: NodeKindSchema.optional(),
  status: ElementsQuerySchema.shape.status,
});
export type NodesQuery = z.infer<typeof NodesQuerySchema>;

/** `/api/v1/elements` (§8.2, T04) — алиас V2 для `/api/v1/nodes` до V3-28 (`Deprecation`). */
@Controller('elements')
@UseInterceptors(new DeprecatedRouteInterceptor('/api/v1/nodes'))
export class ElementsController {
  constructor(
    private readonly registry: NodeRegistry,
    private readonly invoker: NodeInvoker,
  ) {}

  @Get()
  @RequireAction('view')
  list(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(ElementsQuerySchema)) query: ElementsQuery,
  ): Promise<ElementCatalogItem[]> {
    return this.registry.listCatalog(origin.tenantId, query);
  }

  @Get(':key/versions/:version')
  @RequireAction('view')
  getVersion(
    @Origin() origin: RequestOrigin,
    @Param('key', keyPipe) key: string,
    @Param('version', versionPipe) version: string,
  ): Promise<ElementCatalogItem> {
    return this.registry.getCatalogItem(origin.tenantId, key, version);
  }

  @Post(':key/invoke')
  @HttpCode(200)
  @RequireAction('run')
  invoke(
    @Origin() origin: RequestOrigin,
    @Param('key', keyPipe) key: string,
    @Body(new ZodValidationPipe(ElementInvokeRequestSchema)) body: ElementInvokeRequest,
  ): Promise<ElementInvokeResponse> {
    return this.invoker.invoke(origin, key, body, 'api');
  }
}

/** `/api/v1/nodes` — каталог узлов V3 (spec §8.2, V3-06); ключи V2 принимаются как алиасы. */
@Controller('nodes')
export class NodesController {
  constructor(private readonly registry: NodeRegistry) {}

  @Get()
  @RequireAction('view')
  async list(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(NodesQuerySchema)) query: NodesQuery,
  ): Promise<NodeCatalogItem[]> {
    const items = await this.registry.listCatalog(origin.tenantId, {
      ...(query.kind !== undefined && { kind: elementKindFromNodeKind(query.kind) }),
      ...(query.status !== undefined && { status: query.status }),
    });
    return items.map(nodeCatalogItemFromElement);
  }

  @Get(':key/versions/:version')
  @RequireAction('view')
  async getVersion(
    @Origin() origin: RequestOrigin,
    @Param('key', keyPipe) key: string,
    @Param('version', versionPipe) version: string,
  ): Promise<NodeCatalogItem> {
    const catalogKey = await this.registry.resolveCatalogKey(origin.tenantId, key);
    return nodeCatalogItemFromElement(
      await this.registry.getCatalogItem(origin.tenantId, catalogKey, version),
    );
  }
}

/** Вход V2 из одного внешнего item: `{ text }` → `text`, иначе → `json`. */
function legacyInputOf(json: Record<string, unknown>): ElementInvokeInput {
  const keys = Object.keys(json);
  return keys.length === 1 && typeof json['text'] === 'string'
    ? { kind: 'text', data: json['text'] }
    : { kind: 'json', data: json };
}

/**
 * `POST /api/v1/actions/:slug/invoke` — Action как Tool (spec §3.2.1, V3-06). `slug` — ключ узла
 * (V3 или V2-алиас). До V3-1x (`/artifacts/upload`) принимаются только inline `items` (ровно один):
 * `artifactIds` → 501, `file://`/`binary` → 403 `ARTIFACT_PATH_FORBIDDEN`.
 */
@Controller('actions')
export class ActionsController {
  constructor(
    private readonly invoker: NodeInvoker,
    private readonly registry: NodeRegistry,
  ) {}

  @Post(':slug/invoke')
  @HttpCode(200)
  @RequireAction('run')
  async invoke(
    @Origin() origin: RequestOrigin,
    @Param('slug', keyPipe) slug: string,
    @Body() raw: unknown,
  ): Promise<ActionInvokeResponse> {
    const parsed = ActionInvokeRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const forbidden = parsed.error.issues.some(
        (issue) =>
          (issue as { params?: { code?: unknown } }).params?.code === ARTIFACT_PATH_FORBIDDEN,
      );
      throw new ElsyncError(
        forbidden ? ARTIFACT_PATH_FORBIDDEN : 'VALIDATION_FAILED',
        forbidden
          ? 'file:// и binary внешним клиентам запрещены — используйте artifactId'
          : 'Запрос не прошёл валидацию',
        { issues: zodIssues(parsed.error) },
        { status: forbidden ? 403 : 400 },
      );
    }
    const body = parsed.data;
    if (body.artifactIds !== undefined) {
      throw new ElsyncError(
        'ARTIFACT_UPLOAD_NOT_AVAILABLE',
        'artifactIds поддерживаются после появления POST /artifacts/upload',
        undefined,
        { status: 501 },
      );
    }
    const items = body.items ?? [];
    const first = items[0];
    if (items.length !== 1 || first === undefined) {
      throw new ElsyncError(
        'ACTION_INPUT_INVALID',
        'До DAG-раннера V3 действие принимает ровно один item',
        { items: items.length },
        { status: 400 },
      );
    }
    let version: string | undefined;
    if (body.version !== undefined) {
      const semver = SemverSchema.safeParse(body.version);
      if (!semver.success) {
        throw new ElsyncError('VALIDATION_FAILED', 'version: ожидается semver', undefined, {
          status: 400,
        });
      }
      version = semver.data;
    }
    const result = await this.invoker.invoke(
      origin,
      await this.registry.resolveCatalogKey(origin.tenantId, slug),
      {
        ...(version !== undefined && { version }),
        config: body.config,
        input: legacyInputOf(first.json),
      },
      'api',
    );
    return {
      invocationId: result.invocationId,
      outputs: [result.outputs.map(fromLegacyPayload)],
      durationMs: result.durationMs,
    };
  }
}
