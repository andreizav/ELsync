import { Module } from '@nestjs/common';
import { SubagentRouterModule } from '../agents/subagent-router.module.js';
import { NodesModule } from '../nodes/nodes.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { PreviewModule } from '../preview/preview.module.js';
import { PreviewRunnerService } from '../preview/preview-runner.service.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { McpBearerGuard } from './mcp-bearer.guard.js';
import { McpTokenService } from './mcp-token.service.js';
import { McpTokensController } from './mcp-tokens.controller.js';
import { McpToolsService } from './mcp-tools.service.js';
import { McpController } from './mcp.controller.js';
import { MCP_PREVIEW_RUNNER } from './preview-runner.js';
import { UserInputRequestsController } from './user-input-requests.controller.js';
import { UserInputRequestsService } from './user-input-requests.service.js';

@Module({
  imports: [
    NodesModule,
    WorkflowsModule,
    MemoryModule,
    SettingsModule,
    PreviewModule,
    SubagentRouterModule,
  ],
  controllers: [McpController, McpTokensController, UserInputRequestsController],
  providers: [
    McpTokenService,
    McpBearerGuard,
    UserInputRequestsService,
    { provide: MCP_PREVIEW_RUNNER, useExisting: PreviewRunnerService },
    McpToolsService,
  ],
  exports: [McpTokenService, UserInputRequestsService, McpToolsService, MCP_PREVIEW_RUNNER],
})
export class McpModule {}
