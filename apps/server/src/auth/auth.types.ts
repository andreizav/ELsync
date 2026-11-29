import type { AccessGrantView, AuthMode, OriginContext, Role } from '@elsync/shared';

export interface AuthUser {
  id: string;
  tenantId: string;
  role: Role;
  displayName: string;
  email: string | null;
  isLocalOwner: boolean;
}

/** Результат аутентификации запроса (`req.auth`). */
export interface AuthContext {
  mode: AuthMode;
  user: AuthUser;
  /** AccessGrant пользователя (`*` и объектные scope). */
  grants: AccessGrantView[];
}

/**
 * Заготовка `OriginContext` запроса (§3.1): tenant, пользователь, время. `runId`/`namespace`
 * появляются, когда запрос порождает запуск, — их добавляет сервис (T04).
 */
export type RequestOrigin = Omit<OriginContext, 'runId' | 'namespace'> & { userId: string };

/** Минимальный интерфейс HTTP-запроса Express, который нужен guard'ам и interceptor'у. */
export interface ElsyncRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  params: Record<string, string | undefined>;
  query: Record<string, unknown>;
  body?: unknown;
  auth?: AuthContext;
  origin?: RequestOrigin;
  requestId?: string;
}

export interface ElsyncResponse {
  setHeader(name: string, value: string): void;
}
