import { All, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import { IdSchema, type WebhookTokenResponse, type WebhookTriggerInfo } from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { Origin, Public, RequireAction, scopeFromParam } from '../auth/decorators.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { WebhookIncomingMessage } from './webhook-raw-body.js';
import { WebhooksService } from './webhooks.service.js';

const idPipe = new ZodValidationPipe(IdSchema);

interface WebhookHttpRequest extends WebhookIncomingMessage {
  query?: Record<string, unknown>;
  protocol?: string;
}

interface WebhookHttpResponse {
  status(code: number): WebhookHttpResponse;
  json(body: unknown): void;
}

/** Origin сервера для URL вебхука (за nginx — `X-Forwarded-Proto` + `Host`). */
function requestOrigin(req: WebhookHttpRequest): string {
  const forwarded = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? req.protocol ?? 'http';
  const host = req.headers['x-forwarded-host'] ?? req.headers.host ?? '127.0.0.1:3000';
  return `${proto.split(',')[0]?.trim() ?? 'http'}://${Array.isArray(host) ? host[0] : host}`;
}

/**
 * `/webhooks/:namespace/*path` — вне глобального префикса `/api/v1` (configure-app),
 * без сессии (`@Public`): доступ — только токен или HMAC-подпись (WebhooksService).
 */
@Controller('webhooks')
@Public()
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @All(':namespace/*path')
  async receive(
    @Param('namespace') namespace: string,
    @Param('path') path: string | string[],
    @Req() req: WebhookHttpRequest,
    @Res() res: WebhookHttpResponse,
  ): Promise<void> {
    const outcome = await this.webhooks.receive({
      namespace,
      path: Array.isArray(path) ? path.join('/') : path,
      method: req.method ?? 'POST',
      headers: req.headers,
      query: req.query ?? {},
      rawBody: req.rawBody ?? Buffer.alloc(0),
    });
    res.status(outcome.status).json(outcome.body);
  }
}

/** Токен и адрес вебхука TRIGGER-узла (инспектор): `/api/v1/workflows/:id/triggers/:nodeId/webhook`. */
@Controller('workflows/:id/triggers/:nodeId/webhook')
export class WebhookTokensController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  @RequireAction('view', { scopes: scopeFromParam('routine') })
  info(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Param('nodeId', idPipe) nodeId: string,
    @Req() req: WebhookHttpRequest,
  ): Promise<WebhookTriggerInfo> {
    return this.webhooks.info(origin.tenantId, id, nodeId, requestOrigin(req));
  }

  @Post('token')
  @RequireAction('edit', { scopes: scopeFromParam('routine') })
  issueToken(
    @Origin() origin: RequestOrigin,
    @Param('id', idPipe) id: string,
    @Param('nodeId', idPipe) nodeId: string,
    @Req() req: WebhookHttpRequest,
  ): Promise<WebhookTokenResponse> {
    return this.webhooks.issueToken(origin.tenantId, id, nodeId, requestOrigin(req));
  }
}
