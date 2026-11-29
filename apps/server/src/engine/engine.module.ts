import { Module } from '@nestjs/common';
import { ElementsModule } from '../elements/elements.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { RoutinesModule } from '../routines/routines.module.js';
import { RunExecutorService } from './run-executor.service.js';
import { RunRecoveryService } from './run-recovery.service.js';
import { RunsController } from './runs.controller.js';
import { RunsQueueService } from './runs-queue.service.js';
import { RunsService } from './runs.service.js';

@Module({
  imports: [RedisModule, ElementsModule, RoutinesModule],
  controllers: [RunsController],
  providers: [RunsQueueService, RunExecutorService, RunRecoveryService, RunsService],
  exports: [RunsQueueService, RunExecutorService, RunRecoveryService, RunsService],
})
export class EngineModule {}
