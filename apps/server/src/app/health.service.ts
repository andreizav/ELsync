import { readFileSync } from 'node:fs';
import { Injectable } from '@nestjs/common';
import type { HealthComponents, HealthResponse, WorkersHealth } from '@elsync/shared';
import { describeError, withTimeout } from '../common/timeout.js';
import { AiWorkerService } from '../ai-worker/ai-worker.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { MemoryService } from '../memory/memory.service.js';
import { RedisService } from '../redis/redis.service.js';
import { ProcessHeartbeatService } from './process-heartbeat.service.js';

// src/app → dist/app: в обоих случаях package.json сервера на два уровня выше.
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/** Проверка компонента не дольше этого — health не должен зависать вместе с зависимостью. */
export const HEALTH_CHECK_TIMEOUT_MS = 2_000;

@Injectable()
export class HealthService {
  /** Коммит, из которого собран сервер; выставляет entrypoint контейнера. */
  private readonly gitCommit = normalizeCommit(process.env['ELSYNC_GIT_COMMIT']);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly memory: MemoryService,
    private readonly aiWorker: AiWorkerService,
    private readonly heartbeat: ProcessHeartbeatService,
  ) {}

  /**
   * HTTP 200 и при деградации: процесс сервера жив, а состояние зависимостей видно в `components`
   * (healthcheck контейнера не должен перезапускать сервер из-за упавшего Qdrant).
   */
  async check(): Promise<HealthResponse> {
    const [db, redis, qdrant, aiWorker, workers] = await Promise.all([
      this.prisma.health(HEALTH_CHECK_TIMEOUT_MS),
      this.redis.health(HEALTH_CHECK_TIMEOUT_MS),
      this.memory.health(HEALTH_CHECK_TIMEOUT_MS),
      this.aiWorker.health(HEALTH_CHECK_TIMEOUT_MS),
      withTimeout(this.heartbeat.workersHealth(), HEALTH_CHECK_TIMEOUT_MS, 'workers').catch(
        (error: unknown): WorkersHealth => ({
          status: 'down',
          message: describeError(error),
          alive: 0,
          busy: 0,
          role: this.heartbeat.role,
        }),
      ),
    ]);
    const components: HealthComponents = { db, redis, qdrant, aiWorker, workers };
    const allOk = Object.values(components).every((component) => component?.status === 'ok');
    return {
      status: allOk ? 'ok' : 'degraded',
      version: pkg.version,
      gitCommit: this.gitCommit,
      // Флаг публикации появится вместе с publish в T08a.
      publishing: false,
      processRole: this.heartbeat.role,
      components,
    };
  }
}

function normalizeCommit(value: string | undefined): string | null {
  const commit = value?.trim().toLowerCase();
  return commit && /^[0-9a-f]{7,64}$/.test(commit) ? commit : null;
}
