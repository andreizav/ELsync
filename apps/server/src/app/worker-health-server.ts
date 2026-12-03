import { createServer, type Server } from 'node:http';

export interface WorkerHealthSnapshot {
  ok: boolean;
  role: string;
  busy: number;
}

/**
 * Внутренний loopback `/healthz` процесса `worker` (§2.1): публичного HTTP у воркера нет,
 * а docker healthcheck проверяет живой heartbeat. Слушает только 127.0.0.1.
 */
export async function startWorkerHealthServer(
  port: number,
  snapshot: () => WorkerHealthSnapshot,
): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') {
      res.writeHead(404).end();
      return;
    }
    const s = snapshot();
    res
      .writeHead(s.ok ? 200 : 503, { 'content-type': 'application/json' })
      .end(JSON.stringify({ status: s.ok ? 'ok' : 'down', role: s.role, busy: s.busy }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  return server;
}
