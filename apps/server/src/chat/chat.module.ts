import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { PreviewModule } from '../preview/preview.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { TriggersModule } from '../triggers/triggers.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { WorktreesModule } from '../worktrees/worktrees.module.js';
import { ChatController } from './chat.controller.js';
import { ChatEngineService } from './chat-engine.service.js';
import { ChatRealtimeQueueService } from './chat-realtime-queue.service.js';
import { ChatWorkService } from './chat-work.service.js';
import { ChatService } from './chat.service.js';

@Module({
  imports: [
    UsageModule,
    MemoryModule,
    RealtimeModule,
    AgentsModule,
    TriggersModule,
    WorktreesModule,
    PreviewModule,
  ],
  controllers: [ChatController],
  providers: [ChatService, ChatEngineService, ChatRealtimeQueueService, ChatWorkService],
  exports: [ChatService],
})
export class ChatModule {}
