import { Module } from '@nestjs/common';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { SubagentRouterService } from './subagent-router.service.js';

/**
 * Выделенный подмодуль `SubagentRouterService` без циклических импортов между `AgentsModule` и `McpModule`.
 */
@Module({
  imports: [UsageModule, RealtimeModule],
  providers: [SubagentRouterService],
  exports: [SubagentRouterService],
})
export class SubagentRouterModule {}
