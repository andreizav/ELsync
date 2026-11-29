import { Global, Injectable, Module } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { SecretScrubber } from '../security/secret-scrubber.js';

/** Кто совершил действие: пользователь (REST) и/или агентская задача (MCP). */
export interface AuditActor {
  userId?: string | undefined;
  agentJobId?: string | undefined;
}

export interface AuditEntry {
  tenantId: string;
  actor: AuditActor;
  /** `<объект>.<глагол>`: `secret.put`, `provider.delete`, `setting.update` … */
  action: string;
  /** `secret:<id>`, `provider:<id>`, `setting:<key>` … */
  target: string;
  /** Без значений секретов (дополнительно прогоняется через SecretScrubber). */
  details?: Record<string, unknown>;
}

/**
 * Журнал аудита (§13.3): изменения секретов (без значений), настроек и провайдеров; позже —
 * публикации, merge, ответы на CONFIRM, вызовы MCP. Запись — в той же транзакции, что и изменение.
 */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, db: Prisma.TransactionClient = this.prisma): Promise<void> {
    await db.auditLog.create({
      data: {
        tenantId: entry.tenantId,
        actorUserId: entry.actor.userId ?? null,
        actorAgentJobId: entry.actor.agentJobId ?? null,
        action: entry.action,
        target: entry.target,
        details: SecretScrubber.scrubValue(entry.details ?? {}) as Prisma.InputJsonObject,
      },
    });
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
