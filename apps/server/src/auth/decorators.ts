import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import { accessScope, type AccessScopeKind, type Action } from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import type { AuthContext, ElsyncRequest, RequestOrigin } from './auth.types.js';

export const PUBLIC_KEY = 'elsync:public';
export const AUTHENTICATED_KEY = 'elsync:authenticated';
export const REQUIRE_ACTION_KEY = 'elsync:requireAction';
export const REQUIRE_OWNER_KEY = 'elsync:requireOwner';

/** Scope объекта запроса: `routine:<id>` и т.п. Пустой список — только права над `*`. */
export type ScopeResolver = (request: ElsyncRequest) => string[];

export interface RequiredAction {
  action: Action;
  scopes?: ScopeResolver;
}

/** Без аутентификации — только `GET /health` (§8.1). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_KEY, true);

/** «аутент.» в §8.2: любой аутентифицированный пользователь без проверки действия. */
export const Authenticated = (): MethodDecorator & ClassDecorator =>
  SetMetadata(AUTHENTICATED_KEY, true);

/** Требуемое действие (§8.1); `scopes` — как найти объект запроса для объектных AccessGrant. */
export const RequireAction = (
  action: Action,
  options: { scopes?: ScopeResolver } = {},
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_ACTION_KEY, { action, scopes: options.scopes } satisfies RequiredAction);

/** `admin*` в §8.2: дополнительно `Role = OWNER`. */
export const RequireOwner = (): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_OWNER_KEY, true);

/** `scopeFromParam('routine')` → `routine:<req.params.id>`. */
export function scopeFromParam(kind: AccessScopeKind, param = 'id'): ScopeResolver {
  return (request) => {
    const id = request.params[param];
    return id ? [accessScope(kind, id)] : [];
  };
}

function requestOf(ctx: ExecutionContext): ElsyncRequest {
  return ctx.switchToHttp().getRequest<ElsyncRequest>();
}

export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const auth = requestOf(ctx).auth;
  if (!auth)
    throw new ElsyncError('UNAUTHENTICATED', 'Требуется аутентификация', undefined, {
      status: 401,
    });
  return auth satisfies AuthContext;
});

export const Origin = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const origin = requestOf(ctx).origin;
  if (!origin)
    throw new ElsyncError('UNAUTHENTICATED', 'Требуется аутентификация', undefined, {
      status: 401,
    });
  return origin satisfies RequestOrigin;
});
