import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { API_PREFIX, REALTIME_PATH } from '@elsync/shared';
import { isPreviewMode } from './preview-build.js';

interface ExpressMiddlewareApp {
  use(handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void): void;
}

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export function resolvePreviewWebDistDir(repoDir: string): string {
  return path.resolve(repoDir, 'apps', 'web', 'dist', 'web', 'browser');
}

export function hasBuiltPreviewWebAssets(
  repoDir: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env['PREVIEW_HAS_WEB_BUILD'] === '0') return false;
  const indexHtml = path.join(resolvePreviewWebDistDir(repoDir), 'index.html');
  return existsSync(indexHtml);
}

/**
 * Создаёт middleware раздачи статической сборки web для превью-инстанса (`ELSYNC_MODE=preview`, §10.5).
 * Отдаёт файлы только если web пересобирался для превью; пути `/api/v1/*` и `/socket.io/*` пропускаются дальше.
 */
export function createPreviewStaticMiddleware(
  webDistDir: string,
): (req: IncomingMessage, res: ServerResponse, next: () => void) => void {
  const rootDir = path.resolve(webDistDir);
  const indexHtmlPath = path.join(rootDir, 'index.html');

  return (req, res, next) => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      next();
      return;
    }

    const rawUrl = req.url ?? '/';
    const rawPathname = (rawUrl.split('?')[0] ?? '/').trim() || '/';
    if (
      rawPathname === `/${API_PREFIX}` ||
      rawPathname.startsWith(`/${API_PREFIX}/`) ||
      rawPathname === REALTIME_PATH ||
      rawPathname.startsWith(`${REALTIME_PATH}/`)
    ) {
      next();
      return;
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPathname);
    } catch {
      res.statusCode = 400;
      res.end('Bad Request');
      return;
    }

    const relPath = decodedPath.replace(/^\/+/, '');
    const candidate = path.resolve(rootDir, relPath);
    if (candidate !== rootDir && !candidate.startsWith(`${rootDir}${path.sep}`)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }

    let fileToServe: string | null = null;
    if (relPath.length > 0 && existsSync(candidate)) {
      const stat = statSync(candidate);
      if (stat.isFile()) {
        fileToServe = candidate;
      }
    }

    if (!fileToServe) {
      const isAssetRequest = path.extname(relPath).length > 0;
      if (!isAssetRequest && existsSync(indexHtmlPath)) {
        fileToServe = indexHtmlPath;
      }
    }

    if (!fileToServe) {
      next();
      return;
    }

    const ext = path.extname(fileToServe).toLowerCase();
    const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    if (ext === '.html') {
      res.setHeader('Cache-Control', 'no-cache');
    } else if (ext === '.js' || ext === '.css') {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }

    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = createReadStream(fileToServe);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Internal Server Error');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  };
}

export function registerPreviewStaticMiddleware(
  app: INestApplication,
  options: { repoDir?: string; env?: NodeJS.ProcessEnv } = {},
): boolean {
  const env = options.env ?? process.env;
  if (!isPreviewMode(env)) return false;

  const repoDir = path.resolve(
    options.repoDir ?? (env['ELSYNC_REPO_DIR']?.trim() || process.cwd()),
  );
  if (!hasBuiltPreviewWebAssets(repoDir, env)) return false;

  const expressApp = app.getHttpAdapter().getInstance() as unknown as ExpressMiddlewareApp;
  expressApp.use(createPreviewStaticMiddleware(resolvePreviewWebDistDir(repoDir)));
  return true;
}
