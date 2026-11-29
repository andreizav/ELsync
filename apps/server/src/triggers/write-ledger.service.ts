import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service.js';

const LEDGER_TTL_SEC = 15 * 60;
const LEDGER_TTL_MS = LEDGER_TTL_SEC * 1000;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isCaseInsensitiveFs(): boolean {
  return process.platform === 'darwin' || process.platform === 'win32';
}

async function normalizeTargetPath(target: string): Promise<string> {
  if (/^[a-z]+:/i.test(target) && !target.startsWith('/')) {
    return target.normalize('NFC');
  }
  const abs = path.resolve(target);
  const dir = path.dirname(abs);
  const base = path.basename(abs);
  const realDir = await realpath(dir).catch(() => dir);
  const joined = path.join(realDir, base).normalize('NFC');
  return isCaseInsensitiveFs() ? joined.toLowerCase() : joined;
}

/**
 * Анти-петля (write-ledger, §5.2):
 * перед записью в наблюдаемую папку элемент регистрирует `(target, sha256)` с TTL 15 мин.
 * Watcher при событии сверяет sha256 и при совпадении игнорирует событие и удаляет запись.
 */
@Injectable()
export class WriteLedgerService {
  private readonly memoryFallback = new Map<string, { sha256: string; expiresAt: number }>();

  constructor(private readonly redis: RedisService) {}

  async expectWrite(tenantId: string, target: string, sha256: string): Promise<void> {
    const normalized = await normalizeTargetPath(target);
    const key = this.redisKey(tenantId, normalized);
    const client = this.redis.getClient();
    if (client) {
      await client.set(key, sha256, 'EX', LEDGER_TTL_SEC);
      return;
    }
    this.pruneExpired();
    this.memoryFallback.set(key, { sha256, expiresAt: Date.now() + LEDGER_TTL_MS });
  }

  async consumeIfExpected(tenantId: string, target: string, sha256: string): Promise<boolean> {
    const normalized = await normalizeTargetPath(target);
    const key = this.redisKey(tenantId, normalized);
    const client = this.redis.getClient();
    if (client) {
      const stored = await client.get(key);
      if (stored === sha256) {
        await client.del(key);
        return true;
      }
      return false;
    }
    this.pruneExpired();
    const entry = this.memoryFallback.get(key);
    if (entry && entry.sha256 === sha256 && entry.expiresAt > Date.now()) {
      this.memoryFallback.delete(key);
      return true;
    }
    return false;
  }

  private redisKey(tenantId: string, normalizedTarget: string): string {
    return `ledger:${tenantId}:${sha256Hex(normalizedTarget)}`;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, v] of this.memoryFallback) {
      if (v.expiresAt <= now) this.memoryFallback.delete(k);
    }
  }
}
