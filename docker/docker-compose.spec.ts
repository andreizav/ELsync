import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Приёмка T01 (§13.1, §15.1): разбираем `docker compose config` при портах по умолчанию и
 * переопределённых и проверяем IP привязки. Демон docker не нужен — только CLI с compose.
 */
const here = dirname(fileURLToPath(import.meta.url));
const COMPOSE_FILE = join(here, 'docker-compose.yml');
const GPU_FILE = join(here, 'docker-compose.gpu.yml');

const hasCompose = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0;
if (!hasCompose) {
  console.warn('[infra] docker compose не найден — тесты docker-compose.yml пропущены');
}

const LOOPBACK_SERVICES = ['postgres', 'redis', 'qdrant', 'server'] as const;
const DEFAULT_PORTS = { postgres: '5432', redis: '6379', qdrant: '6333', server: '3000' } as const;
const TARGET_PORTS = { postgres: 5432, redis: 6379, qdrant: 6333, server: 3000 } as const;

// Фиктивные значения: тест не должен видеть настоящий .env.
const REQUIRED_ENV = {
  POSTGRES_PASSWORD: 'test-postgres',
  REDIS_PASSWORD: 'test-redis',
  QDRANT_API_KEY: 'test-qdrant',
  AI_WORKER_TOKEN: 'test-ai-worker',
  ELSYNC_MASTER_KEY: 'dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXktMzI=',
  ELSYNC_UID: '1000',
  ELSYNC_GID: '1000',
  ELSYNC_REPO_DIR: '/opt/elsync',
};

interface PortMapping {
  host_ip?: string;
  published?: string;
  target: number;
}

interface ComposeService {
  ports?: PortMapping[] | string[];
  expose?: string[];
  healthcheck?: unknown;
  depends_on?: Record<string, { condition: string }>;
  deploy?: { resources?: { reservations?: { devices?: unknown[] } } };
  environment?: Record<string, string>;
}

interface ComposeConfig {
  services: Record<string, ComposeService>;
}

const tmp = mkdtempSync(join(tmpdir(), 'elsync-compose-'));
const emptyEnvFile = join(tmp, 'empty.env');
writeFileSync(emptyEnvFile, '');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function runCompose(
  args: string[],
  env: Record<string, string>,
  files: string[] = [COMPOSE_FILE],
): ReturnType<typeof spawnSync> {
  const passthrough = ['PATH', 'HOME', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_HOST'] as const;
  const baseEnv: Record<string, string> = {};
  for (const key of passthrough) {
    const value = process.env[key];
    if (value !== undefined) baseEnv[key] = value;
  }
  return spawnSync(
    'docker',
    ['compose', '--env-file', emptyEnvFile, ...files.flatMap((f) => ['-f', f]), ...args],
    { env: { ...baseEnv, ...env }, encoding: 'utf8' },
  );
}

function composeConfig(overrides: Record<string, string> = {}, files?: string[]): ComposeConfig {
  const res = runCompose(['config', '--format', 'json'], { ...REQUIRED_ENV, ...overrides }, files);
  if (res.status !== 0) throw new Error(`docker compose config failed: ${String(res.stderr)}`);
  return JSON.parse(String(res.stdout)) as ComposeConfig;
}

function service(config: ComposeConfig, name: string): ComposeService {
  const svc = config.services[name];
  if (!svc) throw new Error(`service ${name} not found`);
  return svc;
}

function ports(config: ComposeConfig, name: string): PortMapping[] {
  return (service(config, name).ports ?? []) as PortMapping[];
}

describe.skipIf(!hasCompose)('docker/docker-compose.yml', () => {
  it('валиден при значениях портов по умолчанию', () => {
    const config = composeConfig();

    for (const name of LOOPBACK_SERVICES) {
      expect(ports(config, name), name).toEqual([
        expect.objectContaining({
          host_ip: '127.0.0.1',
          published: DEFAULT_PORTS[name],
          target: TARGET_PORTS[name],
        }),
      ]);
    }
    expect(ports(config, 'web')).toEqual([
      expect.objectContaining({ host_ip: '127.0.0.1', published: '8080', target: 80 }),
    ]);
  });

  it('при переопределённых портах IP привязки остаётся 127.0.0.1', () => {
    const config = composeConfig({
      POSTGRES_PORT: '15432',
      REDIS_PORT: '16379',
      QDRANT_PORT: '16333',
      SERVER_PORT: '13000',
      WEB_PORT: '18080',
    });

    const published = { postgres: '15432', redis: '16379', qdrant: '16333', server: '13000' };
    for (const name of LOOPBACK_SERVICES) {
      expect(ports(config, name), name).toEqual([
        expect.objectContaining({
          host_ip: '127.0.0.1',
          published: published[name],
          target: TARGET_PORTS[name],
        }),
      ]);
    }
    expect(ports(config, 'web')).toEqual([
      expect.objectContaining({ host_ip: '127.0.0.1', published: '18080', target: 80 }),
    ]);
  });

  it('ELSYNC_BIND_HOST меняет IP только у web', () => {
    const config = composeConfig({ ELSYNC_BIND_HOST: '100.64.0.10', SERVER_PORT: '13000' });

    expect(ports(config, 'web')).toEqual([
      expect.objectContaining({ host_ip: '100.64.0.10', published: '8080', target: 80 }),
    ]);
    for (const name of LOOPBACK_SERVICES) {
      expect(ports(config, name)[0]?.host_ip, name).toBe('127.0.0.1');
    }
    expect(service(config, 'server').environment?.['ELSYNC_BIND_HOST']).toBe('100.64.0.10');
  });

  it('в исходнике IP баз зашит литералом, у web — ${ELSYNC_BIND_HOST:-127.0.0.1}', () => {
    const res = runCompose(['config', '--no-interpolate', '--format', 'json'], {});
    expect(res.status, String(res.stderr)).toBe(0);
    const raw = JSON.parse(String(res.stdout)) as ComposeConfig;

    for (const name of LOOPBACK_SERVICES) {
      const [spec] = (service(raw, name).ports ?? []) as string[];
      expect(spec, name).toMatch(/^127\.0\.0\.1:\$\{[A-Z_]+_PORT:-\d+\}:\d+$/);
    }
    expect(service(raw, 'web').ports).toEqual([
      '${ELSYNC_BIND_HOST:-127.0.0.1}:${WEB_PORT:-8080}:80',
    ]);
  });

  it('у ai-worker нет опубликованных портов, только expose', () => {
    for (const files of [[COMPOSE_FILE], [COMPOSE_FILE, GPU_FILE]]) {
      const worker = service(composeConfig({}, files), 'ai-worker');
      expect(worker.ports).toBeUndefined();
      expect(worker.expose).toEqual(['8001']);
    }
  });

  it('у всех сервисов есть healthcheck, зависимости ждут service_healthy', () => {
    const config = composeConfig();

    for (const [name, svc] of Object.entries(config.services)) {
      expect(svc.healthcheck, name).toBeDefined();
      for (const [dep, cond] of Object.entries(svc.depends_on ?? {})) {
        expect(cond.condition, `${name} → ${dep}`).toBe('service_healthy');
      }
    }
    expect(Object.keys(service(config, 'server').depends_on ?? {}).sort()).toEqual([
      'ai-worker',
      'postgres',
      'qdrant',
      'redis',
    ]);
  });

  it('Queue Mode (V3-12): server — main, worker — без ports, со своим healthcheck и ожиданием server', () => {
    const config = composeConfig();
    const server = service(config, 'server');
    const worker = service(config, 'worker');

    expect(server.environment?.['ELSYNC_PROCESS_ROLE']).toBe('main');
    expect(worker.environment?.['ELSYNC_PROCESS_ROLE']).toBe('worker');
    expect(worker.ports).toBeUndefined();
    expect(worker.expose).toBeUndefined();
    expect(JSON.stringify(worker.healthcheck)).toContain('127.0.0.1:3001/healthz');
    expect(Object.keys(worker.depends_on ?? {}).sort()).toEqual([
      'postgres',
      'qdrant',
      'redis',
      'server',
    ]);
    // Секреты агентов воркеру не нужны: нет Claude-home и каталога worktree.
    expect(worker.environment?.['ELSYNC_WORKTREES_DIR']).toBeUndefined();
  });

  it('ai-worker по умолчанию CPU/int8/small, GPU-override включает cuda', () => {
    const cpu = service(composeConfig(), 'ai-worker');
    expect(cpu.environment).toMatchObject({
      WHISPER_MODEL: 'small',
      WHISPER_DEVICE: 'cpu',
      WHISPER_COMPUTE_TYPE: 'int8',
    });

    const gpu = service(composeConfig({}, [COMPOSE_FILE, GPU_FILE]), 'ai-worker');
    expect(gpu.environment).toMatchObject({
      WHISPER_DEVICE: 'cuda',
      WHISPER_COMPUTE_TYPE: 'float16',
    });
    expect(gpu.deploy?.resources?.reservations?.devices).toHaveLength(1);
  });

  it('без секретов из .env конфигурация не собирается', () => {
    const res = runCompose(['config', '-q'], {});
    expect(res.status).not.toBe(0);
    expect(String(res.stderr)).toMatch(/POSTGRES_PASSWORD is not set/);
  });
});
