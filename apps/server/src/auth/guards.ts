import {
  Inject,
  Injectable,
  Logger,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ElsyncError } from '../common/elsync-error.js';
import { effectiveActions } from './access-policy.js';
import type { ElsyncRequest } from './auth.types.js';
import {
  AUTHENTICATED_KEY,
  PUBLIC_KEY,
  REQUIRE_ACTION_KEY,
  REQUIRE_OWNER_KEY,
  type RequiredAction,
} from './decorators.js';
import { AUTH_IDENTITY_RESOLVER, type AuthIdentityResolver } from './identity-resolver.js';

function metadata<T>(reflector: Reflector, key: string, ctx: ExecutionContext): T | undefined {
  return reflector.getAllAndOverride<T | undefined>(key, [ctx.getHandler(), ctx.getClass()]);
}

function unauthenticated(): ElsyncError {
  return new ElsyncError('UNAUTHENTICATED', 'Требуется аутентификация', undefined, { status: 401 });
}

/**
 * Глобальный guard №1: аутентификация (`LOCAL_OWNER` в Фазе 1). Без него проходит только `@Public()`.
 * Не-HTTP контексты (WebSocket — T04) здесь не разрешаются: у gateway будет свой guard.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_IDENTITY_RESOLVER) private readonly resolver: AuthIdentityResolver,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return false;
    if (metadata<boolean>(this.reflector, PUBLIC_KEY, ctx)) return true;
    const request = ctx.switchToHttp().getRequest<ElsyncRequest>();
    const auth = await this.resolver.resolve(request);
    if (!auth) throw unauthenticated();
    request.auth = auth;
    return true;
  }
}

/**
 * Глобальный guard №2: права по матрице §8.1. Эндпоинт обязан объявить политику —
 * `@Public()`, `@Authenticated()` или `@RequireAction()`; без неё — 403 (deny by default).
 */
@Injectable()
export class UserRoleGuard implements CanActivate {
  private readonly logger = new Logger(UserRoleGuard.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (metadata<boolean>(this.reflector, PUBLIC_KEY, ctx)) return true;
    const request = ctx.switchToHttp().getRequest<ElsyncRequest>();
    const auth = request.auth;
    if (!auth) throw unauthenticated();

    const required = metadata<RequiredAction>(this.reflector, REQUIRE_ACTION_KEY, ctx);
    const ownerOnly = metadata<boolean>(this.reflector, REQUIRE_OWNER_KEY, ctx) === true;
    const authenticatedOnly = metadata<boolean>(this.reflector, AUTHENTICATED_KEY, ctx) === true;

    if (!required && !ownerOnly && !authenticatedOnly) {
      const handler = `${ctx.getClass().name}.${ctx.getHandler().name}`;
      this.logger.error(`У эндпоинта ${handler} не объявлена политика доступа`);
      throw new ElsyncError('ACCESS_POLICY_MISSING', 'Доступ запрещён', undefined, { status: 403 });
    }
    if (ownerOnly && auth.user.role !== 'OWNER') {
      throw new ElsyncError(
        'FORBIDDEN',
        'Действие доступно только владельцу',
        { requirement: 'owner' },
        {
          status: 403,
        },
      );
    }
    if (required) {
      const scopes = required.scopes?.(request) ?? [];
      if (!effectiveActions(auth, scopes).has(required.action)) {
        throw new ElsyncError(
          'FORBIDDEN',
          `Нет права «${required.action}»`,
          { action: required.action, ...(scopes.length > 0 && { scopes }) },
          { status: 403 },
        );
      }
    }
    return true;
  }
}
