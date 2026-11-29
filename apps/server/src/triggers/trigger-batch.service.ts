import { Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service.js';

const BATCH_TTL_SEC = 3600;

/**
 * Хранилище пачки путей/объектов, накопленных реактивным триггером (debounce / объединение в QUEUED-запуск, §5.1).
 */
@Injectable()
export class TriggerBatchService {
  private readonly memoryBatches = new Map<string, string[]>();

  constructor(private readonly redis: RedisService) {}

  async addPaths(runId: string, paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    const client = this.redis.getClient();
    if (client) {
      const key = this.redisKey(runId);
      await client.sadd(key, ...paths);
      await client.expire(key, BATCH_TTL_SEC);
      return;
    }
    const existing = new Set(this.memoryBatches.get(runId) ?? []);
    for (const p of paths) existing.add(p);
    this.memoryBatches.set(runId, [...existing]);
  }

  async consumePaths(runId: string): Promise<string[] | null> {
    const client = this.redis.getClient();
    if (client) {
      const key = this.redisKey(runId);
      const members = await client.smembers(key);
      if (members.length === 0) return null;
      await client.del(key);
      return members.sort();
    }
    const list = this.memoryBatches.get(runId);
    if (!list || list.length === 0) return null;
    this.memoryBatches.delete(runId);
    return [...list].sort();
  }

  private redisKey(runId: string): string {
    return `trigger:batch:${runId}`;
  }
}
