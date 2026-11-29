import {
  Inject,
  Injectable,
  Optional,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { API_PREFIX } from '@elsync/shared';
import type { ElsyncRequest } from '../auth/auth.types.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PREVIEW_CONFIG, isPreviewMode, type PreviewModuleConfig } from './preview-build.js';

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const ALLOWED_PREVIEW_POST_PATTERNS: readonly RegExp[] = [
  new RegExp(`^/(?:${API_PREFIX}/)?routines/[^/]+/runs$`),
  new RegExp(`^/(?:${API_PREFIX}/)?runs/[^/]+/steps/[^/]+/confirm$`),
  new RegExp(`^/(?:${API_PREFIX}/)?runs/[^/]+/cancel$`),
  new RegExp(`^/(?:${API_PREFIX}/)?alerts/[^/]+/actions$`),
];

export function normalizePreviewRequestPath(rawUrl: string): string {
  const withoutQuery = rawUrl.split('?')[0] ?? rawUrl;
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery || '/';
}

export function isAllowedInPreviewMode(method: string, rawUrl: string): boolean {
  const upperMethod = method.toUpperCase();
  if (READ_ONLY_METHODS.has(upperMethod)) return true;
  if (upperMethod !== 'POST') return false;

  const cleanPath = normalizePreviewRequestPath(rawUrl);
  return ALLOWED_PREVIEW_POST_PATTERNS.some((pattern) => pattern.test(cleanPath));
}

/**
 * Глобальный guard режима `ELSYNC_MODE=preview` (§10.5):
 * разрешает чтение, старт запусков, подтверждения шагов и действия над алертами запуска,
 * отклоняя все остальные мутации (`403 PREVIEW_MUTATION_FORBIDDEN`).
 */
@Injectable()
export class PreviewModeGuard implements CanActivate {
  constructor(
    @Optional() @Inject(PREVIEW_CONFIG) private readonly config?: PreviewModuleConfig | null,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const enabled = this.config?.previewMode ?? isPreviewMode();
    if (!enabled) return true;
    if (ctx.getType() !== 'http') return true;

    const req = ctx.switchToHttp().getRequest<ElsyncRequest>();
    if (isAllowedInPreviewMode(req.method, req.url)) {
      return true;
    }

    throw new ElsyncError(
      'PREVIEW_MUTATION_FORBIDDEN',
      'Изменение конфигурации и сущностей запрещено в preview-режиме (допустимы только запуски и подтверждения)',
      { method: req.method, path: normalizePreviewRequestPath(req.url) },
      { status: 403 },
    );
  }
}
