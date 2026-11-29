import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import {
  CreateAgentJobRequestSchema,
  IdSchema,
  PostAgentMessageRequestSchema,
  type AgentJobView,
  type AgentMessage,
  type CreateAgentJobRequest,
  type PostAgentMessageRequest,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AgentJobsService } from './agent-jobs.service.js';

/** `/api/v1/agent-jobs` — постановка задач и сообщения агенту (`--resume`, §8.2, T08b). */
@Controller('agent-jobs')
export class AgentJobsController {
  constructor(private readonly agentJobs: AgentJobsService) {}

  @Post()
  @RequireAction('edit')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateAgentJobRequestSchema)) body: CreateAgentJobRequest,
  ): Promise<AgentJobView> {
    return this.agentJobs.createJob(origin.tenantId, body, { userId: origin.userId });
  }

  @Post(':id/messages')
  @HttpCode(200)
  @RequireAction('edit')
  postMessage(
    @Origin() origin: RequestOrigin,
    @Param('id', new ZodValidationPipe(IdSchema)) id: string,
    @Body(new ZodValidationPipe(PostAgentMessageRequestSchema)) body: PostAgentMessageRequest,
  ): Promise<AgentMessage> {
    return this.agentJobs.postMessage(origin.tenantId, id, body, { userId: origin.userId });
  }
}
