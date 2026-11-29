import { Body, Controller, Get, HttpCode, Module, Param, Post, Query } from '@nestjs/common';
import {
  ElementInvokeRequestSchema,
  ElementKeySchema,
  ElementsQuerySchema,
  SemverSchema,
  type ElementCatalogItem,
  type ElementInvokeRequest,
  type ElementInvokeResponse,
  type ElementsQuery,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ArtifactsService } from './artifacts.service.js';
import { ElementInvoker, LLM_GATEWAY } from './element-invoker.service.js';
import { ElementRegistry } from './element-registry.service.js';
import { ElementStateService } from './element-state.service.js';

/** `/api/v1/elements` (§8.2, T04). */
@Controller('elements')
export class ElementsController {
  constructor(
    private readonly registry: ElementRegistry,
    private readonly invoker: ElementInvoker,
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
    @Param('key', new ZodValidationPipe(ElementKeySchema)) key: string,
    @Param('version', new ZodValidationPipe(SemverSchema)) version: string,
  ): Promise<ElementCatalogItem> {
    return this.registry.getCatalogItem(origin.tenantId, key, version);
  }

  @Post(':key/invoke')
  @HttpCode(200)
  @RequireAction('run')
  invoke(
    @Origin() origin: RequestOrigin,
    @Param('key', new ZodValidationPipe(ElementKeySchema)) key: string,
    @Body(new ZodValidationPipe(ElementInvokeRequestSchema)) body: ElementInvokeRequest,
  ): Promise<ElementInvokeResponse> {
    return this.invoker.invoke(origin, key, body, 'api');
  }
}

@Module({
  controllers: [ElementsController],
  providers: [
    ArtifactsService,
    ElementStateService,
    ElementRegistry,
    ElementInvoker,
    { provide: LLM_GATEWAY, useValue: undefined },
  ],
  exports: [ArtifactsService, ElementStateService, ElementRegistry, ElementInvoker, LLM_GATEWAY],
})
export class ElementsModule {}
