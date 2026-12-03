import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AgentsModule } from '../agents/agents.module.js';
import { AiWorkerModule } from '../ai-worker/ai-worker.module.js';
import { AlertsModule } from '../alerts/alerts.module.js';
import { AuditModule } from '../audit/audit.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { ChatModule } from '../chat/chat.module.js';
import { ElsyncExceptionFilter } from '../common/exception.filter.js';
import { DatabaseModule } from '../database/database.module.js';
import { DevicesModule } from '../devices/devices.module.js';
import { NodesModule } from '../nodes/nodes.module.js';
import { EngineModule } from '../engine/engine.module.js';
import { GoogleIntegrationModule } from '../integrations/google/google.module.js';
import { McpModule } from '../mcp/mcp.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { PreviewModule } from '../preview/preview.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { RedisModule } from '../redis/redis.module.js';
import { SandboxModule } from '../sandbox/sandbox.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { SecretsModule } from '../secrets/secrets.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { DedupModule } from '../triggers/dedup.module.js';
import { TriggersModule } from '../triggers/triggers.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { WorktreesModule } from '../worktrees/worktrees.module.js';
import { HealthModule } from './health.module.js';

@Module({
  imports: [
    DatabaseModule,
    RedisModule,
    DedupModule,
    DevicesModule,
    AuditModule,
    SecretsModule,
    AiWorkerModule,
    MemoryModule,
    AuthModule,
    HealthModule,
    RealtimeModule,
    SettingsModule,
    UsageModule,
    ProvidersModule,
    ChatModule,
    NodesModule,
    WorkflowsModule,
    EngineModule,
    AlertsModule,
    GoogleIntegrationModule,
    TriggersModule,
    SandboxModule,
    WorktreesModule,
    PreviewModule,
    McpModule,
    AgentsModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: ElsyncExceptionFilter }],
})
export class AppModule {}
