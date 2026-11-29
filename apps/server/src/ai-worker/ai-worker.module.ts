import { Module } from '@nestjs/common';
import { AI_WORKER_FETCH, AiWorkerService } from './ai-worker.service.js';
import { SttController } from './stt.controller.js';

@Module({
  controllers: [SttController],
  providers: [{ provide: AI_WORKER_FETCH, useValue: null }, AiWorkerService],
  exports: [AiWorkerService],
})
export class AiWorkerModule {}
