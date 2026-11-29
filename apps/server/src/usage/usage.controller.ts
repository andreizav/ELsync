import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import {
  ModelPurposeSchema,
  ProviderTypeSchema,
  PutModelPriceRequestSchema,
  PutModelProfileRequestSchema,
  UsageSummaryQuerySchema,
  type ModelPriceView,
  type ModelProfile,
  type ProviderType,
  type PutModelPriceRequest,
  type PutModelProfileRequest,
  type UsageSummaryQuery,
  type UsageSummaryResponse,
} from '@elsync/shared';
import { z } from 'zod';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { UsageService } from './usage.service.js';

/** `/api/v1/model-profiles` (§8.2, T08a). */
@Controller('model-profiles')
export class ModelProfilesController {
  constructor(private readonly usage: UsageService) {}

  @Get()
  @RequireAction('view')
  list(@Origin() origin: RequestOrigin): Promise<ModelProfile[]> {
    return this.usage.listModelProfiles(origin.tenantId);
  }

  @Put(':purpose')
  @RequireAction('admin')
  put(
    @Origin() origin: RequestOrigin,
    @Param('purpose', new ZodValidationPipe(ModelPurposeSchema)) purpose: string,
    @Body(new ZodValidationPipe(PutModelProfileRequestSchema)) body: PutModelProfileRequest,
  ): Promise<ModelProfile> {
    return this.usage.putModelProfile(origin.tenantId, purpose, body, { userId: origin.userId });
  }
}

/** `/api/v1/model-prices` (§8.2, T08a). */
@Controller('model-prices')
export class ModelPricesController {
  constructor(private readonly usage: UsageService) {}

  @Get()
  @RequireAction('view')
  list(): Promise<ModelPriceView[]> {
    return this.usage.listModelPrices();
  }

  @Put(':provider/:modelId')
  @RequireAction('admin')
  put(
    @Origin() origin: RequestOrigin,
    @Param('provider', new ZodValidationPipe(ProviderTypeSchema)) provider: ProviderType,
    @Param('modelId', new ZodValidationPipe(z.string().min(1).max(200))) modelId: string,
    @Body(new ZodValidationPipe(PutModelPriceRequestSchema)) body: PutModelPriceRequest,
  ): Promise<ModelPriceView> {
    return this.usage.putModelPrice(origin.tenantId, provider, modelId, body, {
      userId: origin.userId,
    });
  }
}

/** `/api/v1/usage` (§8.2, T08a). */
@Controller('usage')
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @Get('summary')
  @RequireAction('view')
  summary(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(UsageSummaryQuerySchema)) query: UsageSummaryQuery,
  ): Promise<UsageSummaryResponse> {
    return this.usage.getUsageSummary(origin.tenantId, query);
  }
}
