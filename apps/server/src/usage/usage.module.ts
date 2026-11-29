import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.service.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { SecretsModule } from '../secrets/secrets.module.js';
import { LmStudioProviderService } from '../providers/lm-studio-provider.service.js';
import { LLM_HTTP_FETCH, LlmGatewayService } from './llm-gateway.service.js';
import {
  ModelPricesController,
  ModelProfilesController,
  UsageController,
} from './usage.controller.js';
import { UsageService } from './usage.service.js';

@Module({
  imports: [SecretsModule, AuditModule, RealtimeModule],
  controllers: [ModelProfilesController, ModelPricesController, UsageController],
  providers: [
    { provide: LLM_HTTP_FETCH, useValue: null },
    LmStudioProviderService,
    LlmGatewayService,
    UsageService,
  ],
  exports: [LmStudioProviderService, LlmGatewayService, UsageService],
})
export class UsageModule {}
