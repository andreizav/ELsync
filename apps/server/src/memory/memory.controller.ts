import { Controller, Get, Query } from '@nestjs/common';
import {
  ExperienceSearchQuerySchema,
  type ExperienceSearchQuery,
  type ExperienceSearchResponse,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { MemoryService } from './memory.service.js';

/** `/api/v1/memory` — поиск похожего опыта из Qdrant `elsync_experience_v1` (§14.3, §18). */
@Controller('memory')
export class MemoryController {
  constructor(private readonly memory: MemoryService) {}

  @Get('experience')
  @RequireAction('view')
  searchExperience(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(ExperienceSearchQuerySchema)) query: ExperienceSearchQuery,
  ): Promise<ExperienceSearchResponse> {
    return this.memory.searchExperience(origin.tenantId, query);
  }
}
