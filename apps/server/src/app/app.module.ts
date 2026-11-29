import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AuditModule } from '../audit/audit.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { ElsyncExceptionFilter } from '../common/exception.filter.js';
import { DatabaseModule } from '../database/database.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { SecretsModule } from '../secrets/secrets.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

@Module({
  imports: [
    DatabaseModule,
    AuditModule,
    SecretsModule,
    MemoryModule,
    AuthModule,
    SettingsModule,
    ProvidersModule,
  ],
  controllers: [HealthController],
  providers: [HealthService, { provide: APP_FILTER, useClass: ElsyncExceptionFilter }],
})
export class AppModule {}
