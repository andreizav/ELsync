import { Global, Module } from '@nestjs/common';
import { AiWorkerModule } from '../ai-worker/ai-worker.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';
import { ProcessHeartbeatService } from './process-heartbeat.service.js';

@Global()
@Module({
  imports: [MemoryModule, AiWorkerModule],
  controllers: [HealthController],
  providers: [HealthService, ProcessHeartbeatService],
  exports: [HealthService, ProcessHeartbeatService],
})
export class HealthModule {}
