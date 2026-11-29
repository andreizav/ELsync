import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  type INestApplication,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { API_PREFIX, ErrorResponseSchema } from '@elsync/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ElsyncExceptionFilter } from '../common/exception.filter.js';
import {
  PreviewModeGuard,
  isAllowedInPreviewMode,
  normalizePreviewRequestPath,
} from './preview-mode.guard.js';

@Controller()
class PreviewGuardTestController {
  @Get('routines')
  listRoutines(): { ok: true } {
    return { ok: true };
  }

  @Post('routines')
  createRoutine(): { ok: true } {
    return { ok: true };
  }

  @Patch('routines/:id')
  updateRoutine(): { ok: true } {
    return { ok: true };
  }

  @Put('routines/:id/draft-graph')
  saveGraph(): { ok: true } {
    return { ok: true };
  }

  @Post('routines/:id/runs')
  @HttpCode(201)
  startRun(): { ok: true } {
    return { ok: true };
  }

  @Post('runs/:id/steps/:stepId/confirm')
  @HttpCode(200)
  confirmStep(): { ok: true } {
    return { ok: true };
  }

  @Post('runs/:id/cancel')
  @HttpCode(200)
  cancelRun(): { ok: true } {
    return { ok: true };
  }

  @Post('alerts/:id/actions')
  @HttpCode(200)
  alertAction(): { ok: true } {
    return { ok: true };
  }

  @Put('settings/values/:key')
  putSetting(): { ok: true } {
    return { ok: true };
  }

  @Delete('providers/:id')
  deleteProvider(): { ok: true } {
    return { ok: true };
  }

  @Post('agent-jobs/:id/publish')
  @HttpCode(200)
  publishJob(): { ok: true } {
    return { ok: true };
  }
}

describe('PreviewModeGuard', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PreviewGuardTestController],
      providers: [
        { provide: APP_GUARD, useClass: PreviewModeGuard },
        { provide: APP_FILTER, useClass: ElsyncExceptionFilter },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix(API_PREFIX);
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/${API_PREFIX}`;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('normalizePreviewRequestPath и isAllowedInPreviewMode корректно классифицируют маршруты', () => {
    expect(normalizePreviewRequestPath('/api/v1/routines/abc/runs/?foo=1')).toBe(
      '/api/v1/routines/abc/runs',
    );
    expect(isAllowedInPreviewMode('GET', '/api/v1/settings/values')).toBe(true);
    expect(isAllowedInPreviewMode('HEAD', '/api/v1/health')).toBe(true);
    expect(isAllowedInPreviewMode('OPTIONS', '/api/v1/routines')).toBe(true);
    expect(isAllowedInPreviewMode('POST', '/api/v1/routines/r1/runs')).toBe(true);
    expect(isAllowedInPreviewMode('POST', '/api/v1/runs/r1/steps/s1/confirm')).toBe(true);
    expect(isAllowedInPreviewMode('POST', '/api/v1/runs/r1/cancel')).toBe(true);
    expect(isAllowedInPreviewMode('POST', '/api/v1/alerts/a1/actions')).toBe(true);
    expect(isAllowedInPreviewMode('POST', '/api/v1/routines')).toBe(false);
    expect(isAllowedInPreviewMode('PATCH', '/api/v1/routines/r1')).toBe(false);
    expect(isAllowedInPreviewMode('PUT', '/api/v1/settings/values/k')).toBe(false);
    expect(isAllowedInPreviewMode('DELETE', '/api/v1/providers/p1')).toBe(false);
  });

  it('вне preview-режима пропускает любые мутации', async () => {
    vi.stubEnv('ELSYNC_MODE', 'main');
    const createRes = await fetch(`${baseUrl}/routines`, { method: 'POST' });
    expect(createRes.status).toBe(201);
    const delRes = await fetch(`${baseUrl}/providers/p1`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
  });

  it('в режиме ELSYNC_MODE=preview разрешает GET, старт запусков и подтверждения, но блокирует прочие мутации (403)', async () => {
    vi.stubEnv('ELSYNC_MODE', 'preview');

    expect((await fetch(`${baseUrl}/routines`, { method: 'GET' })).status).toBe(200);
    expect((await fetch(`${baseUrl}/routines/r1/runs`, { method: 'POST' })).status).toBe(201);
    expect(
      (await fetch(`${baseUrl}/runs/run1/steps/step1/confirm`, { method: 'POST' })).status,
    ).toBe(200);
    expect((await fetch(`${baseUrl}/runs/run1/cancel`, { method: 'POST' })).status).toBe(200);
    expect((await fetch(`${baseUrl}/alerts/a1/actions`, { method: 'POST' })).status).toBe(200);

    for (const [method, path] of [
      ['POST', '/routines'],
      ['PATCH', '/routines/r1'],
      ['PUT', '/routines/r1/draft-graph'],
      ['PUT', '/settings/values/foo'],
      ['DELETE', '/providers/p1'],
      ['POST', '/agent-jobs/j1/publish'],
    ] as const) {
      const res = await fetch(`${baseUrl}${path}`, { method });
      expect(res.status, `${method} ${path}`).toBe(403);
      const body = ErrorResponseSchema.parse(await res.json());
      expect(body.error.code).toBe('PREVIEW_MUTATION_FORBIDDEN');
    }
  });
});
