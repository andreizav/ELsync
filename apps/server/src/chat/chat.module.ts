import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module.js';
import { MemoryModule } from '../memory/memory.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { TriggersModule } from '../triggers/triggers.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';

@Module({
  imports: [UsageModule, MemoryModule, RealtimeModule, AgentsModule, TriggersModule],
  controllers: [ChatController],
  providers: [ChatService],
  exports: [ChatService],
})
export class ChatModule {}
