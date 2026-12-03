import type { HttpInterceptorFn } from '@angular/common/http';
import { inject, type EnvironmentProviders, type Provider } from '@angular/core';
import type { Routes } from '@angular/router';
import { REALTIME_SOCKET_FACTORY } from '../core/realtime.service';
import { LAB_ROUTE } from './lab.route';
import { mockApiInterceptor } from './mock-api/mock-api.interceptor';
import { MockBackend } from './mock-api/mock-backend';

/** Dev-инструменты для `pnpm dev:ui`: `/lab` + in-memory mock-API и Realtime без Postgres/Redis/Qdrant. */
export const DEV_ROUTES: Routes = [LAB_ROUTE];
export const DEV_PROVIDERS: (Provider | EnvironmentProviders)[] = [
  MockBackend,
  {
    provide: REALTIME_SOCKET_FACTORY,
    useFactory: () => {
      const backend = inject(MockBackend);
      return () => backend.connectSocket();
    },
  },
];
export const DEV_HTTP_INTERCEPTORS: HttpInterceptorFn[] = [mockApiInterceptor];

/** V3-11b: UI работает на in-memory фикстурах (`pnpm dev:ui`) — шапка показывает бейдж «Демо-данные». */
export const DEV_MOCK_API = true;
