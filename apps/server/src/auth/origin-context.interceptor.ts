import { randomUUID } from 'node:crypto';
import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { ElsyncError } from '../common/elsync-error.js';
import { requestContext } from '../logging/request-context.js';
import type { ElsyncRequest, ElsyncResponse } from './auth.types.js';

const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** tenantId в параметрах, query или теле должен совпадать с tenant пользователя (инвариант 4). */
function assertSameTenant(request: ElsyncRequest, tenantId: string): void {
  const body = request.body;
  const candidates = [
    request.params['tenantId'],
    request.query['tenantId'],
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)['tenantId']
      : undefined,
  ];
  if (candidates.some((value) => value !== undefined && value !== tenantId)) {
    throw new ElsyncError('TENANT_MISMATCH', 'Объект другого tenant недоступен', undefined, {
      status: 403,
    });
  }
}

/**
 * Для каждого аутентифицированного запроса: `x-request-id`, проверка tenant и заготовка
 * `OriginContext` (`req.origin`: tenantId, userId, sourceType=manual, triggeredAt). Обработчик
 * выполняется внутри AsyncLocalStorage — строки pino получают requestId/tenantId/userId.
 */
@Injectable()
export class OriginContextInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const http = ctx.switchToHttp();
    const request = http.getRequest<ElsyncRequest>();
    const incoming = headerValue(request.headers['x-request-id']);
    const requestId = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    request.requestId = requestId;
    http.getResponse<ElsyncResponse>().setHeader('x-request-id', requestId);

    const auth = request.auth;
    if (!auth) return next.handle();
    const { tenantId, id: userId } = auth.user;
    assertSameTenant(request, tenantId);
    request.origin = {
      tenantId,
      userId,
      sourceType: 'manual',
      triggeredAt: new Date().toISOString(),
    };
    const store = { requestId, tenantId, userId };
    return new Observable((subscriber) =>
      requestContext.run(store, () => next.handle().subscribe(subscriber)),
    );
  }
}
