import { Controller, Get, HttpCode, Param, Post, Query, Req, Res } from '@nestjs/common';
import { IdSchema, type PreviewStatus } from '@elsync/shared';
import type { ElsyncRequest, RequestOrigin } from '../auth/auth.types.js';
import { Origin, RequireAction } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PreviewInstanceManager } from './preview-instance.manager.js';
import { PreviewProxyService } from './preview-proxy.service.js';

interface ExpressSessionResponse {
  status(code: number): ExpressSessionResponse;
  setHeader(name: string, value: string): void;
  redirect(status: number, url: string): void;
  end(): void;
}

const idPipe = new ZodValidationPipe(IdSchema);

/** `/api/v1/agent-jobs/:id/preview*` — управление preview-инстансом и cookie-сессией (§10.5, T08b). */
@Controller('agent-jobs')
export class PreviewController {
  constructor(
    private readonly previewManager: PreviewInstanceManager,
    private readonly previewProxy: PreviewProxyService,
  ) {}

  @Post(':id/preview/start')
  @HttpCode(200)
  @RequireAction('edit')
  start(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<PreviewStatus> {
    return this.previewManager.start(origin.tenantId, id);
  }

  @Post(':id/preview/stop')
  @HttpCode(200)
  @RequireAction('edit')
  stop(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<PreviewStatus> {
    return this.previewManager.stop(origin.tenantId, id);
  }

  @Post(':id/preview/restart')
  @HttpCode(200)
  @RequireAction('edit')
  restart(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
  ): Promise<PreviewStatus> {
    return this.previewManager.restart(origin.tenantId, id);
  }

  @Get(':id/preview')
  @RequireAction('view')
  status(@Origin() origin: RequestOrigin, @Param('id', idPipe) id: string): Promise<PreviewStatus> {
    return this.previewManager.getStatus(origin.tenantId, id);
  }

  @Get(':id/preview/session')
  @RequireAction('edit')
  async session(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Req() req: ElsyncRequest,
    @Query('redirect') redirectParam: string | undefined,
    @Res() res: ExpressSessionResponse,
  ): Promise<void> {
    const forwardedProto = req.headers['x-forwarded-proto'];
    const isHttps =
      forwardedProto === 'https' ||
      (Array.isArray(forwardedProto) && forwardedProto[0] === 'https');
    const { cookieHeader, previewUrl } = await this.previewProxy.createSession(
      origin.tenantId,
      id,
      { isHttps },
    );
    res.setHeader('Set-Cookie', cookieHeader);

    if (redirectParam === '1' || redirectParam === 'true') {
      res.redirect(302, previewUrl);
      return;
    }
    res.status(204).end();
  }
}
