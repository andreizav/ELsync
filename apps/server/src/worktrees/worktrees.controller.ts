import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ElementKeySchema,
  IdSchema,
  type AgentGatesResult,
  type AgentJobView,
  type AgentMessage,
  type AgentTaskItem,
  type PublishAgentJobResponse,
  type RebaseAgentJobResponse,
  type WorktreeDiff,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { WorktreeService } from './worktree.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/agent-jobs` — гейты, дифф, подтверждение узлов и публикация worktree (§8.2, T08a). */
@Controller('agent-jobs')
export class WorktreesController {
  constructor(private readonly worktrees: WorktreeService) {}

  @Get()
  @RequireAction('view')
  listJobs(@Origin() origin: RequestOrigin): Promise<AgentTaskItem[]> {
    return this.worktrees.listActiveJobs(origin.tenantId);
  }

  @Get(':id')
  @RequireAction('view')
  getJob(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<AgentJobView> {
    return this.worktrees.getJob(origin.tenantId, id);
  }

  @Get(':id/messages')
  @RequireAction('view')
  messages(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<AgentMessage[]> {
    return this.worktrees.getJobMessages(origin.tenantId, id);
  }

  @Post(':id/nodes/:nodeId/approve')
  @HttpCode(200)
  @RequireAction('approve')
  approveNode(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Param('nodeId', new ZodValidationPipe(ElementKeySchema.or(IdSchema))) nodeId: string,
  ): Promise<{ approved: true; nodeId: string }> {
    return this.worktrees.approveNode(origin.tenantId, id, nodeId, { userId: origin.userId });
  }

  @Get(':id/diff')
  @RequireAction('view')
  diff(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<WorktreeDiff> {
    return this.worktrees.getDiff(origin.tenantId, id);
  }

  @Post(':id/gates')
  @HttpCode(200)
  @RequireAction('edit')
  async gates(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<AgentGatesResult> {
    const out = await this.worktrees.runGates(origin.tenantId, id, 'publish', {
      userId: origin.userId,
    });
    return out.result;
  }

  @Post(':id/rebase')
  @HttpCode(200)
  @RequireAction('edit')
  rebase(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<RebaseAgentJobResponse> {
    return this.worktrees.rebaseOnMain(origin.tenantId, id, { userId: origin.userId });
  }

  @Post(':id/publish')
  @HttpCode(200)
  @RequireAction('publish')
  publish(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<PublishAgentJobResponse> {
    return this.worktrees.publish(origin.tenantId, id, { userId: origin.userId });
  }

  @Post(':id/discard')
  @HttpCode(200)
  @RequireAction('publish')
  discard(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<{ discarded: true }> {
    return this.worktrees.discard(origin.tenantId, id, { userId: origin.userId });
  }
}
