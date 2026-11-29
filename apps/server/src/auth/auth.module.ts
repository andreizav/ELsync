import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import type { MeResponse } from '@elsync/shared';
import { PrismaService } from '../database/prisma.service.js';
import { globalActions, scopedGrants } from './access-policy.js';
import type { AuthContext } from './auth.types.js';
import { Authenticated, CurrentAuth } from './decorators.js';
import { AuthGuard, UserRoleGuard } from './guards.js';
import {
  AUTH_IDENTITY_RESOLVER,
  LocalOwnerIdentityResolver,
  authModeFromEnv,
} from './identity-resolver.js';
import { OriginContextInterceptor } from './origin-context.interceptor.js';

export function toMeResponse(auth: AuthContext): MeResponse {
  const { user } = auth;
  return {
    user: {
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      role: user.role,
      isLocalOwner: user.isLocalOwner,
    },
    tenantId: user.tenantId,
    authMode: auth.mode,
    isOwner: user.role === 'OWNER',
    actions: globalActions(auth),
    grants: scopedGrants(auth),
  };
}

/** `GET /api/v1/me` — текущий пользователь, роль, эффективные действия (§8.2). */
@Controller('me')
export class MeController {
  @Get()
  @Authenticated()
  me(@CurrentAuth() auth: AuthContext): MeResponse {
    return toMeResponse(auth);
  }
}

/** Guard'ы глобальные и идут по порядку: аутентификация → права; затем OriginContext. */
@Module({
  controllers: [MeController],
  providers: [
    {
      provide: AUTH_IDENTITY_RESOLVER,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => {
        authModeFromEnv();
        return new LocalOwnerIdentityResolver(prisma);
      },
    },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: UserRoleGuard },
    { provide: APP_INTERCEPTOR, useClass: OriginContextInterceptor },
  ],
  exports: [AUTH_IDENTITY_RESOLVER],
})
export class AuthModule {}
