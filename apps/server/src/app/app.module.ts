import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

@Module({
  imports: [DatabaseModule, MemoryModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
