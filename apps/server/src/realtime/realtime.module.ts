import { Global, Module } from '@nestjs/common';
import { HealthModule } from '../app/health.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { RealtimeGateway } from './realtime.gateway.js';
import { RealtimeService } from './realtime.service.js';
import { WorkerRealtimeBridge } from './worker-realtime-bridge.js';

@Global()
@Module({
  imports: [RedisModule, AuthModule, HealthModule],
  providers: [RealtimeService, RealtimeGateway, WorkerRealtimeBridge],
  exports: [RealtimeService],
})
export class RealtimeModule {}
