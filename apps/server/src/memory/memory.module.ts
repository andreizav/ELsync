import { Module } from '@nestjs/common';
import { QdrantClient } from '@qdrant/js-client-rest';
import { AiWorkerModule } from '../ai-worker/ai-worker.module.js';
import { requireEnv } from '../common/elsync-error.js';
import { MemoryController } from './memory.controller.js';
import {
  EXPERIENCE_COLLECTION,
  MEMORY_COLLECTION,
  MemoryService,
  QDRANT_CLIENT,
} from './memory.service.js';

@Module({
  imports: [AiWorkerModule],
  controllers: [MemoryController],
  providers: [
    {
      provide: QDRANT_CLIENT,
      useFactory: (): QdrantClient =>
        new QdrantClient({
          url: requireEnv('QDRANT_URL'),
          apiKey: process.env['QDRANT_API_KEY']?.trim() || undefined,
          timeout: 10_000,
          // Без фонового запроса версии при создании клиента: доступность Qdrant видна в /health.
          checkCompatibility: false,
        }),
    },
    { provide: MEMORY_COLLECTION, useValue: EXPERIENCE_COLLECTION },
    MemoryService,
  ],
  exports: [MemoryService],
})
export class MemoryModule {}
