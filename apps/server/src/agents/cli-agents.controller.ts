import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import {
  IdSchema,
  PatchCliAgentRequestSchema,
  type CliAgentCheckResult,
  type CliAgentView,
  type PatchCliAgentRequest,
  type ProviderModelInfo,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CliAgentsService } from './cli-agents.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/cli-agents` — обнаружение, проверка `--version` и настройки CLI-агентов (§8.2, T08b). */
@Controller('cli-agents')
export class CliAgentsController {
  constructor(private readonly cliAgents: CliAgentsService) {}

  @Get()
  @RequireAction('admin')
  list(@Origin() origin: RequestOrigin): Promise<CliAgentView[]> {
    return this.cliAgents.list(origin.tenantId);
  }

  @Get(':id/models')
  @RequireAction('view')
  listModels(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<ProviderModelInfo[]> {
    return this.cliAgents.listModels(origin.tenantId, id);
  }

  @Post(':id/check')
  @HttpCode(200)
  @RequireAction('admin')
  check(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<CliAgentCheckResult> {
    return this.cliAgents.check(origin.tenantId, id, { userId: origin.userId });
  }

  @Patch(':id')
  @RequireAction('admin')
  patch(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(PatchCliAgentRequestSchema)) body: PatchCliAgentRequest,
  ): Promise<CliAgentView> {
    return this.cliAgents.patch(origin.tenantId, id, body, { userId: origin.userId });
  }
}
