import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import type { ComponentHealth } from '@elsync/shared';
import { requireEnv } from '../common/elsync-error.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { describeError, withTimeout } from '../common/timeout.js';

/**
 * PrismaClient (Prisma 7, driver adapter `pg`). Подключение ленивое: сервер стартует и отдаёт
 * `/health` с `db: down`, даже если PostgreSQL временно недоступен.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({ adapter: new PrismaPg({ connectionString: requireEnv('DATABASE_URL') }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Компонент `db` для `GET /health`. */
  async health(timeoutMs: number): Promise<ComponentHealth> {
    try {
      await withTimeout(this.$queryRaw`SELECT 1`, timeoutMs, 'PostgreSQL');
      return { status: 'ok' };
    } catch (error) {
      return { status: 'down', message: describeError(error) };
    }
  }
}
