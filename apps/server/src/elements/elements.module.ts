import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  Post,
  Query,
  type OnModuleInit,
} from '@nestjs/common';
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
import { DevicesModule } from '../devices/devices.module.js';
import { FsRootsService } from '../devices/fs-roots.service.js';
import { GoogleDriveClientService } from '../integrations/google/google-drive.service.js';
import { GoogleIntegrationModule } from '../integrations/google/google.module.js';
import { DedupModule } from '../triggers/dedup.module.js';
import { DedupService } from '../triggers/dedup.service.js';
import { TriggerBatchService } from '../triggers/trigger-batch.service.js';
import { WriteLedgerService } from '../triggers/write-ledger.service.js';
import { LlmGatewayService } from '../usage/llm-gateway.service.js';
import { UsageModule } from '../usage/usage.module.js';
import { ArtifactsService } from './artifacts.service.js';
import { ElementInvoker, LLM_GATEWAY } from './element-invoker.service.js';
import { ElementRegistry } from './element-registry.service.js';
import { ElementStateService } from './element-state.service.js';
import { createImageGrayscaleHandler } from './manipulator/image.grayscale/handler.js';
import { createLlmTransformHandler } from './manipulator/llm.transform/handler.js';
import { createGdriveFolderReceiverHandler } from './receiver/gdrive.folder.receiver/handler.js';
import { createLocalFolderReceiverHandler } from './receiver/local.folder.receiver/handler.js';
import { createUiNotifyReceiverHandler } from './receiver/ui.notify.receiver/handler.js';
import { createGdriveFolderSourceHandler } from './source/gdrive.folder.source/handler.js';
import { createLocalFolderSourceHandler } from './source/local.folder.source/handler.js';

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
  imports: [DevicesModule, DedupModule, GoogleIntegrationModule, UsageModule],
  controllers: [ElementsController],
  providers: [
    ArtifactsService,
    ElementStateService,
    ElementRegistry,
    ElementInvoker,
    { provide: LLM_GATEWAY, useExisting: LlmGatewayService },
  ],
  exports: [ArtifactsService, ElementStateService, ElementRegistry, ElementInvoker, LLM_GATEWAY],
})
export class ElementsModule implements OnModuleInit {
  constructor(
    private readonly registry: ElementRegistry,
    private readonly fsRoots: FsRootsService,
    private readonly dedup: DedupService,
    private readonly writeLedger: WriteLedgerService,
    private readonly batchStore: TriggerBatchService,
    private readonly googleDrive: GoogleDriveClientService,
  ) {}

  onModuleInit(): void {
    this.registry.registerHandler(
      'local.folder.source',
      createLocalFolderSourceHandler({
        fsRoots: this.fsRoots,
        dedup: this.dedup,
        writeLedger: this.writeLedger,
        batchStore: this.batchStore,
      }),
    );
    this.registry.registerHandler(
      'local.folder.receiver',
      createLocalFolderReceiverHandler(this.fsRoots),
    );
    this.registry.registerHandler(
      'gdrive.folder.source',
      createGdriveFolderSourceHandler({
        drive: this.googleDrive,
        writeLedger: this.writeLedger,
      }),
    );
    this.registry.registerHandler(
      'gdrive.folder.receiver',
      createGdriveFolderReceiverHandler(this.googleDrive),
    );
    this.registry.registerHandler('image.grayscale', createImageGrayscaleHandler());
    this.registry.registerHandler('llm.transform', createLlmTransformHandler());
    this.registry.registerHandler('ui.notify.receiver', createUiNotifyReceiverHandler());
  }
}
