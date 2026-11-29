import { AsyncLocalStorage } from 'node:async_hooks';

/** Контекст HTTP-запроса для логов: pino добавляет эти поля к каждой строке внутри запроса. */
export interface RequestContext {
  requestId: string;
  tenantId: string;
  userId: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();
