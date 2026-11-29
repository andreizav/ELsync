import { Injectable, Logger } from '@nestjs/common';
import {
  AccessGrantViewSchema,
  AuthModeSchema,
  RoleSchema,
  type AccessGrantView,
  type AuthMode,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_TENANT_ID } from '../database/seed-database.js';
import type { AuthContext, ElsyncRequest } from './auth.types.js';

export const AUTH_IDENTITY_RESOLVER = Symbol('AUTH_IDENTITY_RESOLVER');

/** Кто делает запрос. `null` — не аутентифицирован (401). Тесты guard подменяют реализацию. */
export interface AuthIdentityResolver {
  resolve(request: ElsyncRequest): Promise<AuthContext | null>;
}

export function authModeFromEnv(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const raw = env['ELSYNC_AUTH_MODE']?.trim() || 'LOCAL_OWNER';
  const mode = AuthModeSchema.safeParse(raw);
  if (!mode.success) {
    throw new ElsyncError(
      'CONFIG_INVALID',
      `ELSYNC_AUTH_MODE: ожидается LOCAL_OWNER или GOOGLE_OAUTH`,
      {
        name: 'ELSYNC_AUTH_MODE',
      },
    );
  }
  if (mode.data === 'GOOGLE_OAUTH') {
    throw new ElsyncError(
      'CONFIG_INVALID',
      'ELSYNC_AUTH_MODE=GOOGLE_OAUTH появится в Фазе 4; в Фазе 1 — только LOCAL_OWNER',
      { name: 'ELSYNC_AUTH_MODE' },
    );
  }
  return mode.data;
}

/**
 * Режим `LOCAL_OWNER` (Фаза 1): логина нет, каждый запрос выполняется от имени единственного
 * владельца tenant `local` (seed). Поэтому web/API по умолчанию слушают только 127.0.0.1 (§13.1).
 */
@Injectable()
export class LocalOwnerIdentityResolver implements AuthIdentityResolver {
  private readonly logger = new Logger(LocalOwnerIdentityResolver.name);

  constructor(private readonly prisma: PrismaService) {}

  async resolve(): Promise<AuthContext> {
    const user = await this.prisma.user.findFirst({
      where: { tenantId: LOCAL_TENANT_ID, isLocalOwner: true },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        tenantId: true,
        role: true,
        displayName: true,
        email: true,
        isLocalOwner: true,
      },
    });
    if (!user) {
      throw new ElsyncError(
        'AUTH_LOCAL_OWNER_MISSING',
        'Владелец не найден: выполните seed (prisma db seed)',
        undefined,
        { status: 503 },
      );
    }
    const role = RoleSchema.parse(user.role);
    return {
      mode: 'LOCAL_OWNER',
      user: { ...user, role },
      grants: role === 'OWNER' ? [] : await this.grants(user.tenantId, user.id),
    };
  }

  private async grants(tenantId: string, userId: string): Promise<AccessGrantView[]> {
    const rows = await this.prisma.accessGrant.findMany({
      where: { tenantId, userId },
      select: { id: true, scope: true, actions: true },
    });
    const grants: AccessGrantView[] = [];
    for (const row of rows) {
      const parsed = AccessGrantViewSchema.safeParse({ scope: row.scope, actions: row.actions });
      if (parsed.success) grants.push(parsed.data);
      else this.logger.warn(`AccessGrant ${row.id} пропущен: неизвестный scope или действие`);
    }
    return grants;
  }
}
