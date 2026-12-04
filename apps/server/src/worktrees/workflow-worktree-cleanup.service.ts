import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { WorkflowDeletionService } from '../workflows/workflow-deletion.service.js';
import { WorktreeService } from './worktree.service.js';

/**
 * При удалении сценария/папки/сбросе проекта аккуратно убирает незавершённые git worktree сценариев
 * (`status` задачи не в `PUBLISHED | DISCARDED`), не создавая циклической зависимости между модулями.
 */
@Injectable()
export class WorkflowWorktreeCleanupService implements OnModuleInit {
  private readonly logger = new Logger(WorkflowWorktreeCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly deletion: WorkflowDeletionService,
    private readonly worktrees: WorktreeService,
  ) {}

  onModuleInit(): void {
    this.deletion.onBeforeWorkflowsDelete(async (tenantId, workflowIds, actor) => {
      const rows = await this.prisma.workflow.findMany({
        where: {
          tenantId,
          id: { in: [...workflowIds] },
          worktreeJobId: { not: null },
        },
        select: {
          worktreeJobId: true,
          worktreeJob: { select: { id: true, status: true } },
        },
      });

      const jobIds = new Set<string>();
      for (const row of rows) {
        const job = row.worktreeJob;
        if (job && job.status !== 'PUBLISHED' && job.status !== 'DISCARDED') {
          jobIds.add(job.id);
        }
      }

      for (const jobId of jobIds) {
        try {
          await this.worktrees.discard(tenantId, jobId, actor);
        } catch (error) {
          this.logger.warn(
            `Не удалось убрать worktree задачи ${jobId} перед удалением сценария: ${describeError(error)}`,
          );
        }
      }
    });
  }
}
