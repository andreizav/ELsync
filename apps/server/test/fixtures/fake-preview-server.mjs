#!/usr/bin/env node
/**
 * Фикстура preview-сервера для интеграционных тестов T08b Phase 4.
 * Использует только встроенные модули Node.js (`node:http`, `node:crypto`):
 * - `GET /api/v1/health` → 200 JSON (для waitForStartupHealth и периодического health-check);
 * - остальные HTTP-запросы → 200 JSON echo (method, url, headers, body, env);
 * - HTTP `upgrade` → полноценный WebSocket RFC 6455 handshake + frame echo.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';

const PORT = Number(process.env['PORT'] ?? 0);
const HOST = process.env['HOST'] || '127.0.0.1';

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const secondByte = buffer[offset + 1];
    const opcode = firstByte & 0x0f;
    const masked = (secondByte & 0x80) !== 0;
    let payloadLen = secondByte & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let maskKey = null;
    if (masked) {
      maskKey = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
    }

    const payload = Buffer.from(buffer.subarray(cursor, cursor + payloadLen));
    if (maskKey) {
      for (let i = 0; i < payload.length; i++) {
        payload[i] = payload[i] ^ maskKey[i % 4];
      }
    }

    frames.push({ opcode, payload });
    offset = cursor + payloadLen;
  }

  return { frames, remaining: buffer.subarray(offset) };
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.url === '/api/v1/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          status: 'ok',
          mode: process.env['ELSYNC_MODE'] ?? null,
          jobId: process.env['PREVIEW_JOB_ID'] ?? null,
          prefix: process.env['BULLMQ_PREFIX'] ?? null,
        }),
      );
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
        body,
        env: {
          ELSYNC_MODE: process.env['ELSYNC_MODE'] ?? null,
          PREVIEW_JOB_ID: process.env['PREVIEW_JOB_ID'] ?? null,
          PREVIEW_HAS_WEB_BUILD: process.env['PREVIEW_HAS_WEB_BUILD'] ?? null,
          PORT: process.env['PORT'] ?? null,
          HOST: process.env['HOST'] ?? null,
          ELSYNC_BIND_HOST: process.env['ELSYNC_BIND_HOST'] ?? null,
          BULLMQ_PREFIX: process.env['BULLMQ_PREFIX'] ?? null,
          HAS_DATABASE_URL: Boolean(process.env['DATABASE_URL']),
          HAS_REDIS_URL: Boolean(process.env['REDIS_URL']),
          HAS_QDRANT_URL: Boolean(process.env['QDRANT_URL']),
          HAS_MASTER_KEY: Boolean(process.env['ELSYNC_MASTER_KEY']),
        },
      }),
    );
  });
});

server.on('upgrade', (req, socket, head) => {
  const wsKey = req.headers['sec-websocket-key'];
  if (typeof wsKey !== 'string' || !wsKey) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return;
  }

  const accept = createHash('sha1')
    .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n'),
  );

  let pending = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

  const processPending = () => {
    const { frames, remaining } = parseWsFrames(pending);
    pending = Buffer.from(remaining);
    for (const frame of frames) {
      if (frame.opcode === 0x8) {
        socket.end(encodeWsFrame(0x8, Buffer.alloc(0)));
        return;
      }
      if (frame.opcode === 0x9) {
        socket.write(encodeWsFrame(0xa, frame.payload));
        continue;
      }
      if (frame.opcode === 0x1 || frame.opcode === 0x2) {
        if (frame.opcode === 0x1) {
          const text = frame.payload.toString('utf8');
          socket.write(encodeWsFrame(0x1, Buffer.from(`echo:${req.url}:${text}`, 'utf8')));
        } else {
          socket.write(encodeWsFrame(0x2, frame.payload));
        }
      }
    }
  };

  if (pending.length > 0) {
    processPending();
  }

  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    processPending();
  });
  socket.on('error', () => {});
});

process.on('SIGTERM', () => {
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 500).unref();
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`fake-preview-server listening on ${HOST}:${PORT}\n`);
});
