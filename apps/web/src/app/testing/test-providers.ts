import type { EnvironmentProviders, Provider } from '@angular/core';
import { provideRouter, type Routes } from '@angular/router';
import { ApiService } from '../core/api.service';
import { REALTIME_SOCKET_FACTORY, type RealtimeSocketLike } from '../core/realtime.service';
import { provideTestTranslate } from './translate-test-helpers';

type ApiOverrides = Partial<Record<keyof ApiService, (...args: never[]) => unknown>>;

/**
 * Фейковый `ApiService`: любой не переопределённый метод отвечает пустым результатом
 * (`list*`/`getFolderTree` → `[]`, остальное → `null`), чтобы компонент не ходил в сеть.
 */
export function fakeApi(overrides: ApiOverrides = {}): ApiService {
  return new Proxy({} as ApiService, {
    get(_target, prop: string) {
      const override = (overrides as Record<string, unknown>)[prop];
      if (typeof override === 'function') return override;
      const returnsList = prop.startsWith('list') || prop === 'getFolderTree';
      return () => Promise.resolve(returnsList ? [] : null);
    },
  });
}

/** Сокет без сети: тест может «прислать» событие сервера через `serverEmit`. */
export class FakeSocket implements RealtimeSocketLike {
  connected = true;
  readonly emitted: { event: string; args: unknown[] }[] = [];
  private readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>();

  on(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  emit(event: string, ...args: unknown[]): this {
    this.emitted.push({ event, args });
    return this;
  }

  disconnect(): this {
    this.connected = false;
    return this;
  }

  serverEmit(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }
}

export interface WebTestOptions {
  api?: ApiOverrides;
  socket?: FakeSocket;
  routes?: Routes;
  lang?: 'ru' | 'en';
}

/** Набор провайдеров для компонентных тестов оболочки: переводы, роутер, API и сокет без сети. */
export function provideWebTest(options: WebTestOptions = {}): (Provider | EnvironmentProviders)[] {
  const socket = options.socket ?? new FakeSocket();
  return [
    ...provideTestTranslate(options.lang ?? 'ru'),
    provideRouter(options.routes ?? []),
    { provide: ApiService, useValue: fakeApi(options.api) },
    { provide: REALTIME_SOCKET_FACTORY, useValue: () => socket },
  ];
}
