import { Module, type OnModuleInit } from '@nestjs/common';
import { DevicesModule } from '../devices/devices.module.js';
import { FsRootsService } from '../devices/fs-roots.service.js';
import { GoogleDriveClientService } from '../integrations/google/google-drive.service.js';
import { GoogleIntegrationModule } from '../integrations/google/google.module.js';
import { DedupModule } from '../triggers/dedup.module.js';
import { DedupService } from '../triggers/dedup.service.js';
import { TriggerBatchService } from '../triggers/trigger-batch.service.js';
import { WriteLedgerService } from '../triggers/write-ledger.service.js';
import { LlmGatewayService } from '../usage/llm-gateway.service.js';
import { SandboxModule } from '../sandbox/sandbox.module.js';
import { QuickJsSandboxService } from '../sandbox/quickjs-sandbox.service.js';
import { UsageModule } from '../usage/usage.module.js';
import { ArtifactsService } from './artifacts.service.js';
import { ActionsController, ElementsController, NodesController } from './nodes.controller.js';
import { NodeInvoker, LLM_GATEWAY } from './node-invoker.service.js';
import { NodeRegistry } from './node-registry.service.js';
import { NodeStateService } from './node-state.service.js';
import { createChatCommandTriggerHandler } from './triggers/chat.command.trigger/handler.js';
import { createScheduleCronTriggerHandler } from './triggers/schedule.cron.trigger/handler.js';
import { createTelegramTeleprotoTriggerHandler } from './triggers/telegram.teleproto.trigger/handler.js';
import { createWebhookHttpTriggerHandler } from './triggers/webhook.http.trigger/handler.js';
import { createEventStubTriggerHandler } from './triggers/whatsapp.baileys.trigger/handler.js';
import { createCodeQuickJsHandler } from './actions/code.quickjs.action/handler.js';
import { createFlowIfHandler } from './actions/flow.if.action/handler.js';
import { createFlowMergeHandler } from './actions/flow.merge.action/handler.js';
import { createImageGrayscaleHandler } from './actions/image.grayscale.action/handler.js';
import { createLlmTransformHandler } from './actions/llm.transform.action/handler.js';
import { createTextTranslateHandler } from './actions/text.translate.action/handler.js';
import { createGdriveFolderReceiverHandler } from './destinations/gdrive.folder.destination/handler.js';
import { createLocalFolderReceiverHandler } from './destinations/local.folder.destination/handler.js';
import { createUiNotifyReceiverHandler } from './destinations/ui.notify.delivery/handler.js';
import { createGdriveFolderSourceHandler } from './triggers/gdrive.folder.trigger/handler.js';
import { createLocalFolderSourceHandler } from './triggers/local.folder.trigger/handler.js';

@Module({
  imports: [DevicesModule, DedupModule, GoogleIntegrationModule, UsageModule, SandboxModule],
  controllers: [NodesController, ActionsController, ElementsController],
  providers: [
    ArtifactsService,
    NodeStateService,
    NodeRegistry,
    NodeInvoker,
    { provide: LLM_GATEWAY, useExisting: LlmGatewayService },
  ],
  exports: [ArtifactsService, NodeStateService, NodeRegistry, NodeInvoker, LLM_GATEWAY],
})
export class NodesModule implements OnModuleInit {
  constructor(
    private readonly registry: NodeRegistry,
    private readonly fsRoots: FsRootsService,
    private readonly dedup: DedupService,
    private readonly writeLedger: WriteLedgerService,
    private readonly batchStore: TriggerBatchService,
    private readonly googleDrive: GoogleDriveClientService,
    private readonly sandbox: QuickJsSandboxService,
  ) {}

  onModuleInit(): void {
    this.registry.registerHandler(
      'local.folder.trigger',
      createLocalFolderSourceHandler({
        fsRoots: this.fsRoots,
        dedup: this.dedup,
        writeLedger: this.writeLedger,
        batchStore: this.batchStore,
      }),
    );
    this.registry.registerHandler(
      'local.folder.destination',
      createLocalFolderReceiverHandler(this.fsRoots),
    );
    this.registry.registerHandler(
      'gdrive.folder.trigger',
      createGdriveFolderSourceHandler({
        drive: this.googleDrive,
        writeLedger: this.writeLedger,
      }),
    );
    this.registry.registerHandler(
      'gdrive.folder.destination',
      createGdriveFolderReceiverHandler(this.googleDrive),
    );
    this.registry.registerHandler('image.grayscale.action', createImageGrayscaleHandler());
    this.registry.registerHandler('webhook.http.trigger', createWebhookHttpTriggerHandler());
    this.registry.registerHandler('schedule.cron.trigger', createScheduleCronTriggerHandler());
    this.registry.registerHandler('chat.command.trigger', createChatCommandTriggerHandler());
    this.registry.registerHandler(
      'whatsapp.baileys.trigger',
      createEventStubTriggerHandler(),
      '0.1.0',
    );
    this.registry.registerHandler(
      'telegram.teleproto.trigger',
      createTelegramTeleprotoTriggerHandler(),
      '0.1.0',
    );
    this.registry.registerHandler('flow.if.action', createFlowIfHandler());
    this.registry.registerHandler('flow.merge.action', createFlowMergeHandler());
    this.registry.registerHandler('code.quickjs.action', createCodeQuickJsHandler(this.sandbox));
    this.registry.registerHandler('llm.transform.action', createLlmTransformHandler());
    this.registry.registerHandler('text.translate.action', createTextTranslateHandler());
    this.registry.registerHandler('ui.notify.delivery', createUiNotifyReceiverHandler());
  }
}
