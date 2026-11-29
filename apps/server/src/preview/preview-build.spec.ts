import { createHash } from 'node:crypto';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildPreviewChildEnv, detectPreviewBuildPlan } from './preview-build.js';
import {
  extractCookieValue,
  parsePreviewProxyTarget,
  stripPreviewCookie,
  verifyTokenHashConstantTime,
} from './preview-proxy.service.js';
import {
  createPreviewStaticMiddleware,
  hasBuiltPreviewWebAssets,
  resolvePreviewWebDistDir,
} from './preview-static.js';

const JOB_UUID = '01937a5e-0001-7000-8000-000000000001';

describe('preview-build и preview-proxy чистые функции', () => {
  it('detectPreviewBuildPlan определяет needsWebBuild строго при затрагивании apps/web/** или packages/shared/**', () => {
    expect(detectPreviewBuildPlan([])).toEqual({ needsWebBuild: false, changedFiles: [] });
    expect(
      detectPreviewBuildPlan([
        'apps/server/src/elements/manipulator/demo/handler.ts',
        'config/settings/definitions/demo.json',
        'docs/notes.md',
      ]).needsWebBuild,
    ).toBe(false);

    expect(detectPreviewBuildPlan(['apps/web/src/app/app.ts']).needsWebBuild).toBe(true);
    expect(detectPreviewBuildPlan(['packages/shared/src/agent.ts']).needsWebBuild).toBe(true);
    expect(
      detectPreviewBuildPlan(['apps/server/src/main.ts', 'apps\\web\\src\\index.html'])
        .needsWebBuild,
    ).toBe(true);
  });

  it('buildPreviewChildEnv выставляет режим preview, loopback и BULLMQ_PREFIX=preview:<jobId>', () => {
    const env = buildPreviewChildEnv({
      jobId: JOB_UUID,
      port: 4123,
      worktreePath: '/tmp/wt/routine-demo',
      hasWebBuild: true,
      parentEnv: {
        PATH: '/usr/bin',
        DATABASE_URL: 'postgresql://db',
        REDIS_URL: 'redis://redis',
        QDRANT_URL: 'http://qdrant:6333',
        ELSYNC_MASTER_KEY: 'master-key',
        HOST: '0.0.0.0',
        ELSYNC_BIND_HOST: '0.0.0.0',
      },
    });

    expect(env['ELSYNC_MODE']).toBe('preview');
    expect(env['PREVIEW_JOB_ID']).toBe(JOB_UUID);
    expect(env['PREVIEW_HAS_WEB_BUILD']).toBe('1');
    expect(env['PORT']).toBe('4123');
    expect(env['HOST']).toBe('127.0.0.1');
    expect(env['ELSYNC_BIND_HOST']).toBe('127.0.0.1');
    expect(env['BULLMQ_PREFIX']).toBe(`preview:${JOB_UUID}`);
    expect(env['ELSYNC_REPO_DIR']).toBe('/tmp/wt/routine-demo');
    expect(env['DATABASE_URL']).toBe('postgresql://db');
    expect(env['REDIS_URL']).toBe('redis://redis');
    expect(env['ELSYNC_MASTER_KEY']).toBe('master-key');
  });

  it('parsePreviewProxyTarget срезает префикс /preview/<jobId> и сохраняет query', () => {
    expect(parsePreviewProxyTarget('/api/v1/health')).toEqual({ kind: 'not_preview' });
    expect(parsePreviewProxyTarget('/preview/not-a-uuid/hello')).toEqual({
      kind: 'invalid_job_id',
      jobId: 'not-a-uuid',
    });
    expect(parsePreviewProxyTarget(`/preview/${JOB_UUID}/`)).toEqual({
      kind: 'match',
      jobId: JOB_UUID,
      upstreamPath: '/',
    });
    expect(parsePreviewProxyTarget(`/preview/${JOB_UUID}`)).toEqual({
      kind: 'match',
      jobId: JOB_UUID,
      upstreamPath: '/',
    });
    expect(parsePreviewProxyTarget(`/preview/${JOB_UUID}/api/v1/health?v=1`)).toEqual({
      kind: 'match',
      jobId: JOB_UUID,
      upstreamPath: '/api/v1/health?v=1',
    });
  });

  it('cookie-утилиты извлекают, очищают и проверяют SHA-256 токена в constant-time', () => {
    const token = 'secret-preview-token-abc';
    const hash = createHash('sha256').update(token, 'utf8').digest('hex');

    expect(extractCookieValue(`a=1; elsync_preview=${token}; b=2`, 'elsync_preview')).toBe(token);
    expect(extractCookieValue('a=1; b=2', 'elsync_preview')).toBeNull();
    expect(stripPreviewCookie(`a=1; elsync_preview=${token}; b=2`)).toBe('a=1; b=2');
    expect(stripPreviewCookie(`elsync_preview=${token}`)).toBeUndefined();

    expect(verifyTokenHashConstantTime(token, hash)).toBe(true);
    expect(verifyTokenHashConstantTime('wrong-token', hash)).toBe(false);
    expect(verifyTokenHashConstantTime('', hash)).toBe(false);
  });
});

describe('preview-static middleware', () => {
  let tmpDir: string | null = null;

  afterEach(async () => {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
      tmpDir = null;
    }
  });

  it('раздаёт сборку web только при наличии index.html и PREVIEW_HAS_WEB_BUILD !== 0', async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'elsync-preview-static-'));
    expect(hasBuiltPreviewWebAssets(tmpDir, { ELSYNC_MODE: 'preview' })).toBe(false);

    const webDir = resolvePreviewWebDistDir(tmpDir);
    await mkdir(webDir, { recursive: true });
    await writeFile(
      path.join(webDir, 'index.html'),
      '<html><body>Preview Web</body></html>',
      'utf8',
    );
    await writeFile(path.join(webDir, 'main.js'), 'console.log("preview");', 'utf8');

    expect(hasBuiltPreviewWebAssets(tmpDir, { ELSYNC_MODE: 'preview' })).toBe(true);
    expect(
      hasBuiltPreviewWebAssets(tmpDir, { ELSYNC_MODE: 'preview', PREVIEW_HAS_WEB_BUILD: '0' }),
    ).toBe(false);

    const middleware = createPreviewStaticMiddleware(webDir);
    const server = http.createServer((req, res) => {
      middleware(req, res, () => {
        res.statusCode = 404;
        res.end('fallthrough');
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('missing server address');
      const base = `http://127.0.0.1:${addr.port}`;

      const indexRes = await fetch(`${base}/`);
      expect(indexRes.status).toBe(200);
      expect(await indexRes.text()).toContain('Preview Web');

      const jsRes = await fetch(`${base}/main.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('content-type')).toContain('application/javascript');

      const spaRes = await fetch(`${base}/routines/123`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('Preview Web');

      const apiRes = await fetch(`${base}/api/v1/health`);
      expect(apiRes.status).toBe(404);
      expect(await apiRes.text()).toBe('fallthrough');

      const socketIoRes = await fetch(`${base}/socket.io/`);
      expect(socketIoRes.status).toBe(404);

      const traversalRes = await fetch(`${base}/..%2F..%2Fetc/passwd`);
      expect(traversalRes.status).toBe(403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
