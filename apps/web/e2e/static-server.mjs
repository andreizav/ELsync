// Раздача собранного web (dist/web/browser или STATIC_ROOT) для Playwright: SPA-fallback на index.html.
// Без E2E_API_URL — смоук без бэкенда (API и Socket.IO мокает тест). С E2E_API_URL — полный e2e:
// /api и /socket.io (включая WebSocket) проксируются на настоящий сервер, как nginx в docker.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env['STATIC_ROOT']
  ? resolve(process.env['STATIC_ROOT'])
  : resolve(fileURLToPath(new URL('../dist/web/browser', import.meta.url)));
const port = Number(process.env['E2E_PORT'] ?? 4300);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

if (!existsSync(join(root, 'index.html'))) {
  console.error(`нет сборки ${root}: сначала pnpm --filter web build`);
  process.exit(1);
}

const api = process.env['E2E_API_URL'] ? new URL(process.env['E2E_API_URL']) : null;
const proxied = (url = '') => api !== null && /^\/(api|socket\.io)\//.test(url);

const server = createServer((req, res) => {
  if (proxied(req.url) && api) {
    const upstream = request(
      {
        host: api.hostname,
        port: api.port,
        method: req.method,
        path: req.url,
        headers: req.headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
    return;
  }
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  let file = normalize(join(root, path));
  if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(root, 'index.html');
  }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

// WebSocket Socket.IO: сырой TCP-туннель после заголовков Upgrade.
server.on('upgrade', (req, socket, head) => {
  if (!proxied(req.url) || !api) return socket.destroy();
  const upstream = connect(Number(api.port), api.hostname, () => {
    const headers = Object.entries(req.headers)
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join('\r\n');
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers}\r\n\r\n`);
    upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(port, '127.0.0.1', () => console.log(`e2e static server http://127.0.0.1:${port}`));
