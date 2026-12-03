import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';

/** Минимальный интерфейс ответа Express: только установка заголовка. */
interface HeaderWritable {
  setHeader(name: string, value: string): unknown;
}

/**
 * Переходные REST-алиасы V2 (`/routines/*`, `/elements/*`) до V3-28: заголовок `Deprecation: true`
 * (RFC 9745) и `Link` на преемника. Ставится до обработчика — попадает и в ответы-ошибки домена.
 * Использование: `@UseInterceptors(new DeprecatedRouteInterceptor('/api/v1/workflows'))`.
 */
export class DeprecatedRouteInterceptor implements NestInterceptor {
  constructor(private readonly successor: string) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = context.switchToHttp().getResponse<HeaderWritable>();
    res.setHeader('Deprecation', 'true');
    res.setHeader('Link', `<${this.successor}>; rel="successor-version"`);
    return next.handle();
  }
}
