import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { IdSchema, type PublicationView, type RevertPublicationResponse } from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PublicationsService } from './publications.service.js';

/** `/api/v1/publications` — ветки, влитые в main, и их безопасный откат. */
@Controller('publications')
export class PublicationsController {
  constructor(private readonly publications: PublicationsService) {}

  @Get()
  @RequireAction('view')
  list(@Origin() origin: RequestOrigin): Promise<PublicationView[]> {
    return this.publications.list(origin.tenantId);
  }

  @Post(':id/revert')
  @HttpCode(200)
  @RequireAction('publish')
  revert(
    @Origin() origin: RequestOrigin,
    @Param('id', new ZodValidationPipe(IdSchema)) id: string,
  ): Promise<RevertPublicationResponse> {
    return this.publications.revert(origin.tenantId, id, { userId: origin.userId });
  }
}
