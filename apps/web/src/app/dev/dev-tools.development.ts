import type { HttpInterceptorFn } from '@angular/common/http';
import type { EnvironmentProviders, Provider } from '@angular/core';
import type { Routes } from '@angular/router';
import { LAB_ROUTE } from './lab.route';

/** Dev-инструменты для `pnpm dev` (реальный бэкенд): только `/lab`, без моков. */
export const DEV_ROUTES: Routes = [LAB_ROUTE];
export const DEV_PROVIDERS: (Provider | EnvironmentProviders)[] = [];
export const DEV_HTTP_INTERCEPTORS: HttpInterceptorFn[] = [];

/** V3-11b: UI работает на in-memory фикстурах (`pnpm dev:ui`) — шапка показывает бейдж «Демо-данные». */
export const DEV_MOCK_API = false;
