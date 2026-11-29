import { Module } from '@nestjs/common';
import { AuditModule } from '../../audit/audit.service.js';
import { RedisModule } from '../../redis/redis.module.js';
import { SecretsModule } from '../../secrets/secrets.module.js';
import { DedupModule } from '../../triggers/dedup.module.js';
import { GOOGLE_DRIVE_TRANSPORT, GoogleDriveClientService } from './google-drive.service.js';
import { GOOGLE_OAUTH_TRANSPORT, GoogleOAuthService } from './google-oauth.service.js';
import { GoogleIntegrationsController } from './google.controller.js';

@Module({
  imports: [RedisModule, SecretsModule, AuditModule, DedupModule],
  controllers: [GoogleIntegrationsController],
  providers: [
    { provide: GOOGLE_OAUTH_TRANSPORT, useValue: null },
    { provide: GOOGLE_DRIVE_TRANSPORT, useValue: null },
    GoogleOAuthService,
    GoogleDriveClientService,
  ],
  exports: [GoogleOAuthService, GoogleDriveClientService],
})
export class GoogleIntegrationModule {}
