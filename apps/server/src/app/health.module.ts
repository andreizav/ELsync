import { Global, Module } from '@nestjs/common';
import { MemoryModule } from '../memory/memory.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

@Global()
@Module({
  imports: [MemoryModule],
  controllers: [HealthController],
  providers: [HealthService],
  exports: [HealthService],
})
export class HealthModule {}
