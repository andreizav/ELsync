import { Module } from '@nestjs/common';
import { NodesModule } from '../nodes/nodes.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { RunExecutorService } from './run-executor.service.js';
import { RunRecoveryService } from './run-recovery.service.js';
import { RunsController, WorkflowRunsController } from './runs.controller.js';
import { RunsQueueService } from './runs-queue.service.js';
import { RunsService } from './runs.service.js';

@Module({
  imports: [RedisModule, NodesModule, WorkflowsModule],
  controllers: [RunsController, WorkflowRunsController],
  providers: [RunsQueueService, RunExecutorService, RunRecoveryService, RunsService],
  exports: [RunsQueueService, RunExecutorService, RunRecoveryService, RunsService],
})
export class EngineModule {}
