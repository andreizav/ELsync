import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  type INestApplication,
} from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  API_PREFIX,
  ErrorResponseSchema,
  MeResponseSchema,
  type AccessGrantView,
  type Role,
} from '@elsync/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ElsyncExceptionFilter } from '../common/exception.filter.js';
import { AuthModule } from './auth.module.js';
import type { AuthContext, RequestOrigin } from './auth.types.js';
import { Origin, Public, RequireAction, RequireOwner, scopeFromParam } from './decorators.js';
import { AUTH_IDENTITY_RESOLVER } from './identity-resolver.js';

const ROUTINE_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const ROUTINE_B = '0b0b0b0b-0000-4000-8000-00000000000b';
const DEVICE = '0d0d0d0d-0000-4000-8000-00000000000d';

/** Эндпоинты-образцы с политиками §8.2 (реальные модули рутин появятся в T04). */
@Controller('t')
class MatrixController {
  @Get('public')
  @Public()
  open(): { ok: true } {
    return { ok: true };
  }

  @Get('routines/:id')
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  view(@Param('id') id: string): { id: string } {
    return { id };
  }

  @Post('routines/:id/runs')
  @HttpCode(200)
  @RequireAction('run', { scopes: scopeFromParam('routine') })
  run(): { ok: true } {
    return { ok: true };
  }

  @Post('routines/:id/publish')
  @HttpCode(200)
  @RequireAction('publish', { scopes: scopeFromParam('routine') })
  publish(): { ok: true } {
    return { ok: true };
  }

  @Get('settings')
  @RequireAction('admin')
  admin(): { ok: true } {
    return { ok: true };
  }

  @Get('integrations/scope-upgrade')
  @RequireAction('admin')
  @RequireOwner()
  adminStar(): { ok: true } {
    return { ok: true };
  }

  @Post('devices/:deviceId/push')
  @HttpCode(200)
  @RequireAction('source_only', { scopes: scopeFromParam('device', 'deviceId') })
  sourceOnly(): { ok: true } {
    return { ok: true };
  }

  @Get('undeclared')
  undeclared(): { ok: true } {
    return { ok: true };
  }

  @Post('echo')
  @HttpCode(200)
  @RequireAction('view')
  echo(@Body() _body: unknown, @Origin() origin: RequestOrigin): RequestOrigin {
    return origin;
  }
}

function authAs(role: Role, grants: AccessGrantView[] = []): AuthContext {
  return {
    mode: 'LOCAL_OWNER',
    user: {
      id: '00000000-0000-4000-8000-0000000000aa',
      tenantId: 'owner',
      role,
      displayName: role,
      email: null,
      isLocalOwner: role === 'OWNER',
    },
    grants,
  };
}

describe('AuthGuard + UserRoleGuard: матрица §8.1', () => {
  let app: INestApplication;
  let base: string;
  let current: AuthContext | null;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AuthModule],
      controllers: [MatrixController],
      providers: [{ provide: APP_FILTER, useClass: ElsyncExceptionFilter }],
    })
      .overrideProvider(AUTH_IDENTITY_RESOLVER)
      .useValue({ resolve: () => Promise.resolve(current) })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix(API_PREFIX);
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/${API_PREFIX}`;
  });

  beforeEach(() => {
    current = authAs('OWNER');
  });

  afterAll(async () => {
    await app?.close();
  });

  async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
    });
    const json: unknown = await res.json();
    return { status: res.status, json };
  }

  const errorCode = (json: unknown): string => ErrorResponseSchema.parse(json).error.code;

  it('OWNER: всё, включая publish и admin*', async () => {
    for (const [method, path] of [
      ['GET', `/t/routines/${ROUTINE_A}`],
      ['POST', `/t/routines/${ROUTINE_A}/publish`],
      ['GET', '/t/settings'],
      ['GET', '/t/integrations/scope-upgrade'],
      ['POST', `/t/devices/${DEVICE}/push`],
    ] as const) {
      expect((await call(method, path)).status, path).toBe(200);
    }
  });

  it('ADMIN: view/run/admin — да; publish и admin* — 403, даже с grant publish', async () => {
    current = authAs('ADMIN', [{ scope: `routine:${ROUTINE_A}`, actions: ['publish'] }]);
    expect((await call('GET', `/t/routines/${ROUTINE_A}`)).status).toBe(200);
    expect((await call('POST', `/t/routines/${ROUTINE_A}/runs`)).status).toBe(200);
    expect((await call('GET', '/t/settings')).status).toBe(200);
    const publish = await call('POST', `/t/routines/${ROUTINE_A}/publish`);
    expect(publish.status).toBe(403);
    expect(errorCode(publish.json)).toBe('FORBIDDEN');
    expect((await call('GET', '/t/integrations/scope-upgrade')).status).toBe(403);
  });

  it('CONSOLE_RESTRICTED без grant → 403 на view', async () => {
    current = authAs('CONSOLE_RESTRICTED');
    const res = await call('GET', `/t/routines/${ROUTINE_A}`);
    expect(res.status).toBe(403);
    expect(ErrorResponseSchema.parse(res.json).error.details).toMatchObject({
      action: 'view',
      scopes: [`routine:${ROUTINE_A}`],
    });
  });

  it('CONSOLE_RESTRICTED с grant view на routine:<A> → 200 только для этой рутины', async () => {
    current = authAs('CONSOLE_RESTRICTED', [{ scope: `routine:${ROUTINE_A}`, actions: ['view'] }]);
    expect((await call('GET', `/t/routines/${ROUTINE_A}`)).status).toBe(200);
    expect((await call('GET', `/t/routines/${ROUTINE_B}`)).status).toBe(403);
    expect((await call('POST', `/t/routines/${ROUTINE_A}/runs`)).status).toBe(403);
    expect((await call('GET', '/t/settings')).status).toBe(403);
  });

  it('CONSOLE_RESTRICTED: grant не поднимает выше потолка роли (admin/publish)', async () => {
    current = authAs('CONSOLE_RESTRICTED', [{ scope: '*', actions: ['view', 'admin', 'publish'] }]);
    expect((await call('GET', `/t/routines/${ROUTINE_B}`)).status).toBe(200);
    expect((await call('GET', '/t/settings')).status).toBe(403);
    expect((await call('POST', `/t/routines/${ROUTINE_A}/publish`)).status).toBe(403);
  });

  it('CHILD_SOURCE_ONLY: только source_only на своё устройство', async () => {
    current = authAs('CHILD_SOURCE_ONLY', [
      { scope: `device:${DEVICE}`, actions: ['source_only', 'view'] },
    ]);
    expect((await call('POST', `/t/devices/${DEVICE}/push`)).status).toBe(200);
    expect((await call('GET', `/t/routines/${ROUTINE_A}`)).status).toBe(403);
    const me = MeResponseSchema.parse((await call('GET', '/me')).json);
    expect(me.actions).toEqual([]);
    expect(me.grants).toEqual([{ scope: `device:${DEVICE}`, actions: ['source_only'] }]);
  });

  it('без аутентификации → 401, @Public() — 200', async () => {
    current = null;
    const res = await call('GET', `/t/routines/${ROUTINE_A}`);
    expect(res.status).toBe(401);
    expect(errorCode(res.json)).toBe('UNAUTHENTICATED');
    expect((await call('GET', '/t/public')).status).toBe(200);
    expect((await call('GET', '/me')).status).toBe(401);
  });

  it('эндпоинт без политики доступа закрыт (deny by default)', async () => {
    const res = await call('GET', '/t/undeclared');
    expect(res.status).toBe(403);
    expect(errorCode(res.json)).toBe('ACCESS_POLICY_MISSING');
  });

  it('GET /me: OWNER — все действия; ADMIN — без publish', async () => {
    const owner = MeResponseSchema.parse((await call('GET', '/me')).json);
    expect(owner).toMatchObject({ tenantId: 'owner', authMode: 'LOCAL_OWNER', isOwner: true });
    expect(owner.actions).toEqual([
      'view',
      'run',
      'edit',
      'approve',
      'publish',
      'admin',
      'source_only',
    ]);

    current = authAs('ADMIN');
    const admin = MeResponseSchema.parse((await call('GET', '/me')).json);
    expect(admin.isOwner).toBe(false);
    expect(admin.actions).toEqual(['view', 'run', 'edit', 'approve', 'admin']);
  });

  it('OriginContextInterceptor: origin запроса и запрет чужого tenantId', async () => {
    const ok = await call('POST', '/t/echo', { text: 'x' });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({
      tenantId: 'owner',
      userId: '00000000-0000-4000-8000-0000000000aa',
      sourceType: 'manual',
    });
    const foreign = await call('POST', '/t/echo', { tenantId: 'other' });
    expect(foreign.status).toBe(403);
    expect(errorCode(foreign.json)).toBe('TENANT_MISMATCH');
  });
});
