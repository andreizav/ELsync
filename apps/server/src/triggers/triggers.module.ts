import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module.js';
import { EngineModule } from '../engine/engine.module.js';
import { GoogleDriveClientService } from '../integrations/google/google-drive.service.js';
import { GoogleIntegrationModule } from '../integrations/google/google.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { DedupModule } from './dedup.module.js';
import { EventRunService } from './event-run.service.js';
import { DRIVE_CHANGES_CLIENT, TriggersService } from './triggers.service.js';
import { WebhookTokensController, WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

@Module({
  imports: [
    RedisModule,
    DedupModule,
    NodesModule,
    WorkflowsModule,
    EngineModule,
    GoogleIntegrationModule,
  ],
  controllers: [WebhooksController, WebhookTokensController],
  providers: [
    { provide: DRIVE_CHANGES_CLIENT, useExisting: GoogleDriveClientService },
    TriggersService,
    EventRunService,
    WebhooksService,
  ],
  exports: [TriggersService, EventRunService],
})
export class TriggersModule {}
