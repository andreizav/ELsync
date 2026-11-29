import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { describeError } from '../common/timeout.js';
import { RunsQueueService } from './runs-queue.service.js';

/**
 * Восстановление незавершённых запусков после рестарта сервера (§4.4):
 * возвращает `RUNNING`/`QUEUED`-запуски без живого воркера в очередь, сбрасывая прерванные
 * шаги (`RUNNING` → `PENDING` с сохранением `inputSnapshotId`).
 */
@Injectable()
export class RunRecoveryService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RunRecoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly queue: RunsQueueService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.redis.isConfigured) return;
    void this.recoverOrphanedRuns().catch((error: unknown) => {
      this.logger.warn(`RunRecoveryService: ${describeError(error)}`);
    });
  }

  async recoverOrphanedRuns(): Promise<number> {
    const candidates = await this.prisma.run.findMany({
      where: { status: { in: ['RUNNING', 'QUEUED'] } },
      select: { id: true, tenantId: true, routineId: true, status: true },
    });

    const orphaned = candidates.filter((r) => !this.queue.isRunActiveLocally(r.id));
    if (orphaned.length === 0) return 0;

    const orphanedIds = orphaned.map((r) => r.id);
    await this.prisma.$transaction(async (tx) => {
      await tx.runStep.updateMany({
        where: { runId: { in: orphanedIds }, status: 'RUNNING' },
        data: { status: 'PENDING' },
      });
      await tx.runItem.updateMany({
        where: { runId: { in: orphanedIds }, status: 'RUNNING' },
        data: { status: 'PENDING' },
      });
      await tx.run.updateMany({
        where: { id: { in: orphanedIds }, status: 'RUNNING' },
        data: { status: 'QUEUED' },
      });
    });

    const routines = new Map<string, { tenantId: string; routineId: string }>();
    for (const r of orphaned) {
      routines.set(`${r.tenantId}:${r.routineId}`, {
        tenantId: r.tenantId,
        routineId: r.routineId,
      });
    }

    for (const { tenantId, routineId } of routines.values()) {
      await this.queue.dispatchRoutine(tenantId, routineId);
    }

    this.logger.log(`Восстановлено запусков после рестарта: ${orphaned.length}`);
    return orphaned.length;
  }
}
