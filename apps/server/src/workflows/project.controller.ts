import { Controller, HttpCode, Post } from '@nestjs/common';
import type { ResetProjectResponse } from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { WorkflowDeletionService } from './workflow-deletion.service.js';

/** `/api/v1/project` — операции уровня текущего проекта (`tenantId`). */
@Controller('project')
export class ProjectController {
  constructor(private readonly deletion: WorkflowDeletionService) {}

  @Post('reset')
  @HttpCode(200)
  @RequireAction('admin')
  reset(@Origin() origin: RequestOrigin): Promise<ResetProjectResponse> {
    return this.deletion.resetProject(origin.tenantId, { userId: origin.userId });
  }
}
