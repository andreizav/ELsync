import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.service.js';
import { MemoryModule } from '../memory/memory.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { WORKTREE_COMMAND_RUNNER, WorktreeService } from './worktree.service.js';
import { WorkflowWorktreeCleanupService } from './workflow-worktree-cleanup.service.js';
import { WorktreesController } from './worktrees.controller.js';
import { PublicationsController } from './publications.controller.js';
import { PublicationsService } from './publications.service.js';

@Module({
  imports: [RedisModule, WorkflowsModule, AuditModule, MemoryModule, RealtimeModule],
  controllers: [WorktreesController, PublicationsController],
  providers: [
    { provide: WORKTREE_COMMAND_RUNNER, useValue: null },
    WorktreeService,
    WorkflowWorktreeCleanupService,
    PublicationsService,
  ],
  exports: [WorktreeService, PublicationsService],
})
export class WorktreesModule {}
