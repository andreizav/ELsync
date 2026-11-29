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
  type UpdateAiProviderRequest,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ProvidersService } from './providers.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/providers` — CRUD ИИ-провайдеров, действие `admin` (§8.2, T03). */
@Controller('providers')
@RequireAction('admin')
export class ProvidersController {
  constructor(private readonly providers: ProvidersService) {}

  @Get()
  list(@Origin() origin: RequestOrigin): Promise<AiProvider[]> {
    return this.providers.list(origin.tenantId);
  }

  @Post()
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateAiProviderRequestSchema)) body: CreateAiProviderRequest,
  ): Promise<AiProvider> {
    return this.providers.create(origin.tenantId, body, { userId: origin.userId });
  }

  @Patch(':id')
  update(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(UpdateAiProviderRequestSchema)) body: UpdateAiProviderRequest,
  ): Promise<AiProvider> {
    return this.providers.update(origin.tenantId, id, body, { userId: origin.userId });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<void> {
    await this.providers.delete(origin.tenantId, id, { userId: origin.userId });
  }
}

@Module({ controllers: [ProvidersController], providers: [ProvidersService] })
export class ProvidersModule {}
