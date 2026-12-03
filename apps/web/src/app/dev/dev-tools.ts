import type { HttpInterceptorFn } from '@angular/common/http';
import type { EnvironmentProviders, Provider } from '@angular/core';
import type { Routes } from '@angular/router';

/**
 * Dev-инструменты UI-First (V3-01) — production-вариант: пусто.
 * Конфигурации сборки подменяют файл (`angular.json` → `fileReplacements`):
 * `development` → `dev-tools.development.ts` (маршрут `/lab`),
 * `mock` → `dev-tools.mock.ts` (`/lab` + in-memory mock-API и Realtime).
 * Поэтому `/lab` и моки физически отсутствуют в production-бандле (проверка — `scripts/check-prod-bundle.mjs`).
 */
export const DEV_ROUTES: Routes = [];
export const DEV_PROVIDERS: (Provider | EnvironmentProviders)[] = [];
export const DEV_HTTP_INTERCEPTORS: HttpInterceptorFn[] = [];

/** V3-11b: UI работает на in-memory фикстурах (`pnpm dev:ui`) — шапка показывает бейдж «Демо-данные». */
export const DEV_MOCK_API = false;
