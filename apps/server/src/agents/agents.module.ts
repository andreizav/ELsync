import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.service.js';
import { McpModule } from '../mcp/mcp.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { PreviewModule } from '../preview/preview.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { SecretsModule } from '../secrets/secrets.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { WorktreesModule } from '../worktrees/worktrees.module.js';
import { AgentJobsQueueService } from './agent-jobs-queue.service.js';
import { AgentJobsController } from './agent-jobs.controller.js';
import { AgentJobsService } from './agent-jobs.service.js';
import { CLI_SPAWN_FN, CliAgentRunner } from './cli-agent-runner.service.js';
import { CLI_VERSION_EXEC, CliAgentsService } from './cli-agents.service.js';
import { CliAgentsController } from './cli-agents.controller.js';

@Module({
  imports: [
    RedisModule,
    AuditModule,
    SecretsModule,
    UsageModule,
    RealtimeModule,
    MemoryModule,
    WorkflowsModule,
    WorktreesModule,
    PreviewModule,
    McpModule,
  ],
  controllers: [CliAgentsController, AgentJobsController],
  providers: [
    { provide: CLI_VERSION_EXEC, useValue: null },
    { provide: CLI_SPAWN_FN, useValue: null },
    CliAgentsService,
    CliAgentRunner,
    AgentJobsQueueService,
    AgentJobsService,
  ],
  exports: [CliAgentsService, CliAgentRunner, AgentJobsQueueService, AgentJobsService],
})
export class AgentsModule {}
