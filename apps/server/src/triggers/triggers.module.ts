import { Module } from '@nestjs/common';
import { ElementsModule } from '../elements/elements.module.js';
import { EngineModule } from '../engine/engine.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { RoutinesModule } from '../routines/routines.module.js';
import { DedupModule } from './dedup.module.js';
import { DRIVE_CHANGES_CLIENT, TriggersService } from './triggers.service.js';

@Module({
  imports: [RedisModule, DedupModule, ElementsModule, RoutinesModule, EngineModule],
  providers: [{ provide: DRIVE_CHANGES_CLIENT, useValue: null }, TriggersService],
  exports: [TriggersService],
})
export class TriggersModule {}
