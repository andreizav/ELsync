import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  AGENT_LOG_TAIL_MAX_BYTES,
  ChatScopeTypeV3Schema,
  CreateAgentInstructionRequestV3Schema,
  IdSchema,
  type AgentInstructionLogResponse,
  type AgentInstructionView,
  type CreateAgentInstructionRequestV3,
} from '@elsync/shared';
import { z } from 'zod';
import type { AuthContext, RequestOrigin } from '../auth/auth.types.js';
import { CurrentAuth, Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AgentInstructionsService } from './agent-instructions.service.js';

const ListAgentInstructionsQuerySchema = z.strictObject({
  scopeType: ChatScopeTypeV3Schema.optional(),
  scopeId: z.string().min(1).max(200).optional(),
  workflowId: IdSchema.optional(),
  chatSessionId: IdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
type ListAgentInstructionsQuery = z.infer<typeof ListAgentInstructionsQuerySchema>;

const LogTailQuerySchema = z.strictObject({
  tail: z.coerce.number().int().min(256).max(AGENT_LOG_TAIL_MAX_BYTES).optional(),
});
type LogTailQuery = z.infer<typeof LogTailQuerySchema>;

/** `/api/v1/agent-instructions` — DB-First инструкции CLI-оркестраторам в git worktree (V3-19, spec §8.2). */
@Controller('agent-instructions')
export class AgentInstructionsController {
  constructor(private readonly instructions: AgentInstructionsService) {}

  @Get()
  @RequireAction('view')
  list(
    @Origin() origin: RequestOrigin,
    @Query(new ZodValidationPipe(ListAgentInstructionsQuerySchema))
    query: ListAgentInstructionsQuery,
  ): Promise<AgentInstructionView[]> {
    return this.instructions.list(origin.tenantId, query);
  }

  @Get(':id')
  @RequireAction('view')
  getOne(
    @Origin() origin: RequestOrigin,
    @Param('id', new ZodValidationPipe(IdSchema)) id: string,
  ): Promise<AgentInstructionView> {
    return this.instructions.getById(origin.tenantId, id);
  }

  @Get(':id/log')
  @RequireAction('view')
  getLog(
    @Origin() origin: RequestOrigin,
    @Param('id', new ZodValidationPipe(IdSchema)) id: string,
    @Query(new ZodValidationPipe(LogTailQuerySchema)) query: LogTailQuery,
  ): Promise<AgentInstructionLogResponse> {
    return this.instructions.getLog(origin.tenantId, id, query.tail);
  }

  @Post()
  @RequireAction('edit')
  create(
    @Origin() origin: RequestOrigin,
    @Body(new ZodValidationPipe(CreateAgentInstructionRequestV3Schema))
    body: CreateAgentInstructionRequestV3,
    @CurrentAuth() auth?: AuthContext,
  ): Promise<AgentInstructionView> {
    return this.instructions.create(
      origin.tenantId,
      body,
      { userId: origin.userId },
      auth?.user.role ?? 'OWNER',
    );
  }
}
