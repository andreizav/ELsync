import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  CreateAiProviderRequestSchema,
  IdSchema,
  UpdateAiProviderRequestSchema,
  type AiProvider,
  type CreateAiProviderRequest,
  type ProviderCheckResponse,
  type ProviderModelInfo,
  type UpdateAiProviderRequest,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { LlmGatewayService } from '../usage/llm-gateway.service.js';
import { UsageModule } from '../usage/usage.module.js';
import { ProvidersService } from './providers.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/providers` — CRUD ИИ-провайдеров, действие `admin` / `view` (§8.2, T03/T08a). */
@Controller('providers')
export class ProvidersController {
  constructor(
    private readonly providers: ProvidersService,
    private readonly llmGateway: LlmGatewayService,
  ) {}

  @Get()
  @RequireAction('admin')
  list(@Origin() origin: RequestOrigin): Promise<AiProvider[]> {
    return this.providers.list(origin.tenantId);
  }

  @Post()
  @RequireAction('admin')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateAiProviderRequestSchema)) body: CreateAiProviderRequest,
  ): Promise<AiProvider> {
    return this.providers.create(origin.tenantId, body, { userId: origin.userId });
  }

  @Patch(':id')
  @RequireAction('admin')
  update(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UpdateAiProviderRequestSchema)) body: UpdateAiProviderRequest,
  ): Promise<AiProvider> {
    return this.providers.update(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAction('admin')
  async remove(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<void> {
    await this.providers.delete(origin.tenantId, id, { userId: origin.userId });
  }

  @Post(':id/check')
  @HttpCode(200)
  @RequireAction('admin')
  check(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<ProviderCheckResponse> {
    return this.llmGateway.checkProvider(origin.tenantId, id, { userId: origin.userId });
  }

  @Get(':id/models')
  @RequireAction('view')
  models(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<ProviderModelInfo[]> {
    return this.llmGateway.listProviderModels(origin.tenantId, id);
  }
}

@Module({
  imports: [UsageModule],
  controllers: [ProvidersController],
  providers: [ProvidersService],
})
export class ProvidersModule {}
