import { Module } from '@nestjs/common';
import { ElementsModule } from '../elements/elements.module.js';
import { EngineModule } from '../engine/engine.module.js';
import { GoogleDriveClientService } from '../integrations/google/google-drive.service.js';
import { GoogleIntegrationModule } from '../integrations/google/google.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { RoutinesModule } from '../routines/routines.module.js';
import { DedupModule } from './dedup.module.js';
import { DRIVE_CHANGES_CLIENT, TriggersService } from './triggers.service.js';

@Module({
  imports: [
    RedisModule,
    DedupModule,
    ElementsModule,
    RoutinesModule,
    EngineModule,
    GoogleIntegrationModule,
  ],
  providers: [
    { provide: DRIVE_CHANGES_CLIENT, useExisting: GoogleDriveClientService },
    TriggersService,
  ],
  exports: [TriggersService],
})
export class TriggersModule {}
