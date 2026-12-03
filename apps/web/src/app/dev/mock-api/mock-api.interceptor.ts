import type { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { API_PREFIX } from '@elsync/shared/constants';
import { MockBackend } from './mock-backend';

/** Перехват REST `/api/v1/**` стендом `MockBackend`; ассеты (i18n) идут в сеть как обычно. */
export const mockApiInterceptor: HttpInterceptorFn = (req, next) =>
  new URL(req.url, 'http://mock').pathname.startsWith(`/${API_PREFIX}/`)
    ? inject(MockBackend).handle(req)
    : next(req);
