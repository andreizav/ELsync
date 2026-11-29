import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http, {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type net from 'node:net';
import type { Duplex } from 'node:stream';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type INestApplication,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { IdSchema } from '@elsync/shared';
import type { ElsyncRequest } from '../auth/auth.types.js';
import { AUTH_IDENTITY_RESOLVER, type AuthIdentityResolver } from '../auth/identity-resolver.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import { PREVIEW_CONFIG, isPreviewMode, type PreviewModuleConfig } from './preview-build.js';

export const PREVIEW_COOKIE_NAME = 'elsync_preview';
const DEFAULT_TOKEN_TTL_SEC = 86_400;

interface ExpressRouterApp {
  use(
    path: string,
    handler: (req: ExpressPreviewRequest, res: ServerResponse, next: () => void) => void,
  ): void;
}

interface ExpressPreviewRequest extends IncomingMessage {
  originalUrl?: string;
}

export type ParsedPreviewTarget =
  | { kind: 'not_preview' }
  | { kind: 'invalid_job_id'; jobId: string }
  | { kind: 'match'; jobId: string; upstreamPath: string };

export function previewTokenRedisKey(jobId: string): string {
  return `preview:token:${jobId}`;
}

export function hashPreviewToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Разбирает URL вида `/preview/<jobId>/...`.
 * Решение по префиксу (§10.5, T08b): `/preview/<jobId>` срезается перед проксированием,
 * чтобы статика Angular (`--base-href /preview/<jobId>/`, файлы в корне `dist/web/browser/`),
 * REST (`/api/v1/*`) и Socket.IO (`/socket.io/*`) на preview-сервере работали по обычным путям.
 */
export function parsePreviewProxyTarget(rawUrl: string): ParsedPreviewTarget {
  const qIdx = rawUrl.indexOf('?');
  const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const search = qIdx >= 0 ? rawUrl.slice(qIdx) : '';

  if (pathname !== '/preview' && !pathname.startsWith('/preview/')) {
    return { kind: 'not_preview' };
  }

  const match = /^\/preview\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match || !match[1]) {
    return { kind: 'not_preview' };
  }

  const jobId = match[1];
  if (!IdSchema.safeParse(jobId).success) {
    return { kind: 'invalid_job_id', jobId };
  }

  const restPath = match[2] ?? '/';
  return {
    kind: 'match',
    jobId,
    upstreamPath: `${restPath || '/'}${search}`,
  };
}

export function extractCookieValue(
  cookieHeader: string | string[] | undefined,
  cookieName: string,
): string | null {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  if (!raw) return null;

  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = trimmed.slice(0, eqIdx).trim();
    if (name !== cookieName) continue;
    const val = trimmed.slice(eqIdx + 1).trim();
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  }
  return null;
}

export function stripPreviewCookie(
  cookieHeader: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
  if (!raw) return undefined;
  const kept = raw
    .split(';')
    .map((p) => p.trim())
    .filter((p) => {
      if (!p) return false;
      const eqIdx = p.indexOf('=');
      const name = eqIdx > 0 ? p.slice(0, eqIdx).trim() : p;
      return name !== PREVIEW_COOKIE_NAME;
    });
  return kept.length > 0 ? kept.join('; ') : undefined;
}

export function verifyTokenHashConstantTime(token: string, expectedSha256Hex: string): boolean {
  if (!token || !expectedSha256Hex) return false;
  const actualBuf = Buffer.from(hashPreviewToken(token), 'utf8');
  const expectedBuf = Buffer.from(expectedSha256Hex, 'utf8');
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

function buildForwardHeaders(
  headers: IncomingHttpHeaders,
  port: number,
  jobId: string,
): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (key.toLowerCase() === 'cookie') continue;
    out[key] = value;
  }

  const sanitizedCookie = stripPreviewCookie(headers.cookie);
  if (sanitizedCookie !== undefined) {
    out['cookie'] = sanitizedCookie;
  }

  if (!out['x-forwarded-host'] && headers.host) {
    out['x-forwarded-host'] = headers.host;
  }
  out['x-forwarded-prefix'] = `/preview/${jobId}`;
  out['host'] = `127.0.0.1:${port}`;
  return out;
}

function sendJsonError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent || res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: { code, message } }));
}

function writeSocketHttpError(
  socket: Duplex,
  status: number,
  statusText: string,
  code: string,
  message: string,
): void {
  if (!socket.writable) return;
  const body = JSON.stringify({ error: { code, message } });
  const response = [
    `HTTP/1.1 ${status} ${statusText}`,
    'Connection: close',
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body, 'utf8')}`,
    '',
    body,
  ].join('\r\n');
  socket.end(response, () => {
    socket.destroy();
  });
}

/**
 * Cookie-сессии и встроенный `node:http` прокси (`/preview/:jobId/*`, HTTP + WebSocket upgrade, D4/D5, §10.5).
 */
@Injectable()
export class PreviewProxyService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PreviewProxyService.name);
  private readonly attachedServers = new WeakSet<http.Server>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(AUTH_IDENTITY_RESOLVER) private readonly identityResolver: AuthIdentityResolver,
    @Optional() private readonly httpAdapterHost?: HttpAdapterHost,
    @Optional() @Inject(PREVIEW_CONFIG) private readonly config?: PreviewModuleConfig | null,
  ) {}

  onApplicationBootstrap(): void {
    if (isPreviewMode()) return;
    const server = this.httpAdapterHost?.httpAdapter?.getHttpServer() as http.Server | undefined;
    if (server) {
      this.attachUpgradeListener(server);
    }
  }

  attach(app: INestApplication): void {
    if (isPreviewMode()) return;

    const expressApp = app.getHttpAdapter().getInstance() as unknown as ExpressRouterApp;
    expressApp.use(
      '/preview',
      (req: ExpressPreviewRequest, res: ServerResponse, next: () => void) => {
        void this.handleHttpRequest(req, res, next);
      },
    );

    const httpServer = app.getHttpServer() as http.Server | undefined;
    if (httpServer) {
      this.attachUpgradeListener(httpServer);
    }
  }

  private attachUpgradeListener(server: http.Server): void {
    if (this.attachedServers.has(server)) return;
    this.attachedServers.add(server);
    server.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    });
  }

  async createSession(
    tenantId: string,
    jobId: string,
    options: { isHttps?: boolean } = {},
  ): Promise<{ cookieHeader: string; previewUrl: string }> {
    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId },
      select: { id: true },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }

    const client = this.redis.getClient();
    if (!this.redis.isConfigured || !client) {
      throw new ElsyncError(
        'REDIS_UNAVAILABLE',
        'Redis недоступен для выдачи cookie-сессии preview',
        undefined,
        { status: 503 },
      );
    }

    const ttlSec = this.resolveTokenTtlSec();
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashPreviewToken(token);
    await client.set(previewTokenRedisKey(jobId), tokenHash, 'EX', ttlSec);

    const previewUrl = `/preview/${jobId}/`;
    const parts = [
      `${PREVIEW_COOKIE_NAME}=${token}`,
      'HttpOnly',
      'SameSite=Strict',
      `Path=${previewUrl}`,
      `Max-Age=${ttlSec}`,
    ];
    if (options.isHttps) {
      parts.push('Secure');
    }

    return { cookieHeader: parts.join('; '), previewUrl };
  }

  private resolveTokenTtlSec(): number {
    if (
      this.config?.tokenTtlSec !== undefined &&
      Number.isFinite(this.config.tokenTtlSec) &&
      this.config.tokenTtlSec > 0
    ) {
      return Math.floor(this.config.tokenTtlSec);
    }
    const raw = process.env['PREVIEW_TOKEN_TTL_SEC']?.trim();
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
    }
    return DEFAULT_TOKEN_TTL_SEC;
  }

  private async handleHttpRequest(
    req: ExpressPreviewRequest,
    res: ServerResponse,
    next: () => void,
  ): Promise<void> {
    const rawUrl =
      typeof req.originalUrl === 'string' && req.originalUrl.length > 0
        ? req.originalUrl
        : (req.url ?? '');
    const target = parsePreviewProxyTarget(rawUrl);
    if (target.kind === 'not_preview') {
      next();
      return;
    }
    if (target.kind === 'invalid_job_id') {
      sendJsonError(res, 404, 'PREVIEW_NOT_FOUND', 'Превью не найдено');
      return;
    }

    const verified = await this.verifyPreviewRequest(req, target.jobId, rawUrl);
    if (!verified.ok) {
      sendJsonError(res, verified.status, verified.code, verified.message);
      return;
    }

    const port = verified.port;
    const proxyReq = http.request(
      {
        host: '127.0.0.1',
        port,
        method: req.method ?? 'GET',
        path: target.upstreamPath,
        headers: buildForwardHeaders(req.headers, port, target.jobId),
      },
      (proxyRes) => {
        if (res.headersSent) {
          proxyRes.resume();
          return;
        }
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );

    proxyReq.on('error', (error) => {
      this.logger.warn(`Ошибка HTTP-прокси preview ${target.jobId}: ${describeError(error)}`);
      sendJsonError(res, 502, 'PREVIEW_UPSTREAM_ERROR', 'Превью-сервер не отвечает');
    });

    req.on('aborted', () => {
      proxyReq.destroy();
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });

    req.pipe(proxyReq);
  }

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const rawUrl = req.url ?? '';
    const target = parsePreviewProxyTarget(rawUrl);
    if (target.kind === 'not_preview') {
      return;
    }

    socket.on('error', () => {});

    if (target.kind === 'invalid_job_id') {
      writeSocketHttpError(socket, 404, 'Not Found', 'PREVIEW_NOT_FOUND', 'Превью не найдено');
      return;
    }

    const verified = await this.verifyPreviewRequest(req, target.jobId, rawUrl);
    if (!verified.ok) {
      const statusText =
        verified.status === 401
          ? 'Unauthorized'
          : verified.status === 403
            ? 'Forbidden'
            : verified.status === 404
              ? 'Not Found'
              : 'Bad Gateway';
      writeSocketHttpError(socket, verified.status, statusText, verified.code, verified.message);
      return;
    }

    const port = verified.port;
    const proxyReq = http.request({
      host: '127.0.0.1',
      port,
      method: req.method ?? 'GET',
      path: target.upstreamPath,
      headers: buildForwardHeaders(req.headers, port, target.jobId),
    });

    socket.on('error', () => {
      proxyReq.destroy();
    });

    proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
      const clientNetSocket = socket as Duplex & Partial<Pick<net.Socket, 'setTimeout'>>;
      clientNetSocket.setTimeout?.(0);
      proxySocket.setTimeout(0);

      let responseHead = `HTTP/${proxyRes.httpVersion} ${proxyRes.statusCode ?? 101} ${
        proxyRes.statusMessage ?? 'Switching Protocols'
      }\r\n`;
      for (let i = 0; i < proxyRes.rawHeaders.length; i += 2) {
        const name = proxyRes.rawHeaders[i];
        const value = proxyRes.rawHeaders[i + 1];
        if (name !== undefined && value !== undefined) {
          responseHead += `${name}: ${value}\r\n`;
        }
      }
      responseHead += '\r\n';

      socket.write(responseHead);
      if (proxyHead.length > 0) {
        socket.write(proxyHead);
      }
      if (head.length > 0) {
        proxySocket.write(head);
      }

      proxySocket.pipe(socket);
      socket.pipe(proxySocket);

      proxySocket.on('error', () => {
        socket.destroy();
      });
      socket.on('error', () => {
        proxySocket.destroy();
      });
      proxySocket.on('close', () => {
        socket.destroy();
      });
      socket.on('close', () => {
        proxySocket.destroy();
      });
    });

    proxyReq.on('response', (proxyRes) => {
      const chunks: string[] = [
        `HTTP/${proxyRes.httpVersion} ${proxyRes.statusCode ?? 502} ${
          proxyRes.statusMessage ?? 'Bad Gateway'
        }\r\n`,
      ];
      for (let i = 0; i < proxyRes.rawHeaders.length; i += 2) {
        const name = proxyRes.rawHeaders[i];
        const value = proxyRes.rawHeaders[i + 1];
        if (name !== undefined && value !== undefined) {
          chunks.push(`${name}: ${value}\r\n`);
        }
      }
      chunks.push('\r\n');
      socket.write(chunks.join(''));
      proxyRes.pipe(socket);
    });

    proxyReq.on('error', (error) => {
      this.logger.warn(`Ошибка WS-прокси preview ${target.jobId}: ${describeError(error)}`);
      writeSocketHttpError(
        socket,
        502,
        'Bad Gateway',
        'PREVIEW_UPSTREAM_ERROR',
        'Превью-сервер не отвечает',
      );
    });

    proxyReq.end();
  }

  private async verifyPreviewRequest(
    req: IncomingMessage,
    jobId: string,
    rawUrl: string,
  ): Promise<
    { ok: true; port: number } | { ok: false; status: number; code: string; message: string }
  > {
    const fakeReq: ElsyncRequest = {
      method: req.method ?? 'GET',
      url: rawUrl,
      headers: req.headers as Record<string, string | string[] | undefined>,
      params: {},
      query: {},
    };
    const auth = await this.identityResolver.resolve(fakeReq).catch(() => null);
    if (!auth) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Требуется аутентификация',
      };
    }

    const token = extractCookieValue(req.headers.cookie, PREVIEW_COOKIE_NAME);
    if (!token) {
      return {
        ok: false,
        status: 403,
        code: 'PREVIEW_COOKIE_MISSING',
        message: 'Отсутствует cookie-токен preview',
      };
    }

    const redisClient = this.redis.getClient();
    if (!this.redis.isConfigured || !redisClient) {
      return {
        ok: false,
        status: 503,
        code: 'REDIS_UNAVAILABLE',
        message: 'Redis недоступен',
      };
    }

    const expectedHash = await redisClient.get(previewTokenRedisKey(jobId));
    if (!expectedHash || !verifyTokenHashConstantTime(token, expectedHash)) {
      return {
        ok: false,
        status: 403,
        code: 'PREVIEW_COOKIE_INVALID',
        message: 'Недействительный cookie-токен preview',
      };
    }

    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId: auth.user.tenantId },
      include: { worktree: { select: { previewPort: true, status: true } } },
    });
    if (!job || !job.worktree) {
      return {
        ok: false,
        status: 404,
        code: 'PREVIEW_NOT_FOUND',
        message: 'Превью-инстанс не найден',
      };
    }

    const port = job.worktree.previewPort;
    if (
      port === null ||
      !['CREATING', 'ACTIVE', 'TESTING', 'READY'].includes(job.worktree.status)
    ) {
      return {
        ok: false,
        status: 502,
        code: 'PREVIEW_NOT_RUNNING',
        message: 'Превью-инстанс не запущен',
      };
    }

    return { ok: true, port };
  }
}
