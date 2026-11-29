import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { ComponentHealth } from '@elsync/shared';
import { Redis, type RedisOptions } from 'ioredis';
import { describeError, withTimeout } from '../common/timeout.js';

/**
 * Общий клиент Redis (§4.1, §9). При отсутствии `REDIS_URL` работает в отключённом режиме
 * (unit-тесты и интеграционные тесты без Redis не падают и не держат открытые сокеты).
 */
@Injectable()
export class RedisService implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  private readonly url = process.env['REDIS_URL']?.trim() ?? null;
  private client: Redis | null = null;
  private readonly children = new Set<Redis>();

  get isConfigured(): boolean {
    return this.url !== null && this.url.length > 0;
  }

  get redisUrl(): string | null {
    return this.url;
  }

  /** Основное подключение (ленивое). */
  getClient(): Redis | null {
    if (!this.url) return null;
    if (!this.client) {
      this.client = this.createRawConnection(this.url, { maxRetriesPerRequest: null });
    }
    return this.client;
  }

  /** Выделенное подключение для BullMQ / Socket.IO pub/sub; закрывается при остановке модуля. */
  createConnection(extra: RedisOptions = {}): Redis | null {
    if (!this.url) return null;
    const conn = this.createRawConnection(this.url, {
      maxRetriesPerRequest: null,
      ...extra,
    });
    this.children.add(conn);
    return conn;
  }

  async health(timeoutMs: number): Promise<ComponentHealth> {
    const client = this.getClient();
    if (!client) {
      return { status: 'down', message: 'REDIS_URL не задан' };
    }
    try {
      const pong = await withTimeout(client.ping(), timeoutMs, 'Redis');
      return pong === 'PONG'
        ? { status: 'ok' }
        : { status: 'degraded', message: `неожиданный ответ Redis: ${pong}` };
    } catch (error) {
      return { status: 'down', message: describeError(error) };
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const all = [...this.children, ...(this.client ? [this.client] : [])];
    this.children.clear();
    this.client = null;
    await Promise.allSettled(
      all.map(async (conn) => {
        try {
          if (conn.status === 'end') return;
          if (conn.status === 'wait') {
            conn.disconnect(false);
            return;
          }
          await conn.quit();
        } catch {
          conn.disconnect(false);
        }
      }),
    );
  }

  private createRawConnection(url: string, options: RedisOptions): Redis {
    const conn = new Redis(url, {
      lazyConnect: true,
      enableReadyCheck: true,
      ...options,
    });
    conn.on('error', (error) => {
      this.logger.warn(`Redis: ${describeError(error)}`);
    });
    return conn;
  }
}
