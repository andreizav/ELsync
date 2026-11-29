import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * Приёмка T01 (§15.2): bootstrap.sh повторно запускается без перезаписи .env.
 * Скрипт копируется во временный «репозиторий» и запускается в режиме --only-env,
 * поэтому тест не трогает настоящий .env и не требует Linux/Docker.
 */
const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, 'bootstrap.sh');

const KEYS = [
  'POSTGRES_PASSWORD',
  'REDIS_PASSWORD',
  'QDRANT_API_KEY',
  'AI_WORKER_TOKEN',
  'ELSYNC_MASTER_KEY',
  'ELSYNC_UID',
  'ELSYNC_GID',
  'ELSYNC_REPO_DIR',
  'ELSYNC_FS_ROOTS',
  'ELSYNC_BIND_HOST',
];

const has = (cmd: string, args: string[]): boolean =>
  spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const canRun = has('bash', ['-c', 'true']) && has('openssl', ['version']);
if (!canRun) console.warn('[infra] нет bash или openssl — тесты bootstrap.sh пропущены');

// На macOS /bin/bash — 3.2: режим --only-env обязан работать и в нём.
const shells = ['bash', ...(existsSync('/bin/bash') ? ['/bin/bash'] : [])];

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeRepo(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'elsync-bootstrap-')));
  roots.push(root);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'docker'));
  copyFileSync(SCRIPT, join(root, 'scripts', 'bootstrap.sh'));
  writeFileSync(join(root, 'docker', 'docker-compose.yml'), 'services: {}\n');
  return root;
}

function runBootstrap(root: string, shell = 'bash', args = ['--only-env', '--yes']) {
  return spawnSync(shell, [join(root, 'scripts', 'bootstrap.sh'), ...args], {
    env: {
      PATH: process.env['PATH'] ?? '/usr/bin:/bin',
      HOME: root,
      ELSYNC_FS_ROOTS: join(root, 'files'),
    },
    encoding: 'utf8',
  });
}

function parseEnv(file: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) result.set(match[1], match[2]);
  }
  return result;
}

const mode = (file: string): number => statSync(file).mode & 0o777;

describe.skipIf(!canRun)('scripts/bootstrap.sh --only-env', () => {
  it.each(shells)('создаёт полный .env с правами 600 (%s)', (shell) => {
    const root = makeRepo();

    const res = runBootstrap(root, shell);

    expect(res.status, res.stderr).toBe(0);
    const envFile = join(root, '.env');
    expect(mode(envFile)).toBe(0o600);

    const env = parseEnv(envFile);
    expect([...env.keys()]).toEqual(KEYS);
    for (const key of [
      'POSTGRES_PASSWORD',
      'REDIS_PASSWORD',
      'QDRANT_API_KEY',
      'AI_WORKER_TOKEN',
    ]) {
      expect(env.get(key), key).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(Buffer.from(env.get('ELSYNC_MASTER_KEY') ?? '', 'base64')).toHaveLength(32);
    expect(env.get('ELSYNC_UID')).toBe(String(statSync(root).uid));
    expect(env.get('ELSYNC_GID')).toBe(String(statSync(root).gid));
    expect(env.get('ELSYNC_REPO_DIR')).toBe(root);
    expect(env.get('ELSYNC_FS_ROOTS')).toBe(join(root, 'files'));
    expect(env.get('ELSYNC_BIND_HOST')).toBe('127.0.0.1');
    expect(statSync(join(root, 'files')).isDirectory()).toBe(true);
    // Секреты не попадают в вывод скрипта.
    expect(`${res.stdout}${res.stderr}`).not.toContain(env.get('ELSYNC_MASTER_KEY'));
  });

  it.each(shells)('повторный запуск не меняет .env ни на байт (%s)', (shell) => {
    const root = makeRepo();
    const envFile = join(root, '.env');
    expect(runBootstrap(root, shell).status).toBe(0);
    const before = readFileSync(envFile);

    const res = runBootstrap(root, shell);

    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(envFile).equals(before)).toBe(true);
    expect(res.stderr).toContain('не изменён');
  });

  it('в существующем .env значения не трогаются, дописываются только недостающие ключи', () => {
    const root = makeRepo();
    const envFile = join(root, '.env');
    writeFileSync(
      envFile,
      'POSTGRES_PASSWORD=keep-me\nELSYNC_BIND_HOST=100.64.0.10\nWEB_PORT=18080',
      {
        mode: 0o644,
      },
    );

    const res = runBootstrap(root);

    expect(res.status, res.stderr).toBe(0);
    expect(mode(envFile)).toBe(0o600);
    const content = readFileSync(envFile, 'utf8');
    expect(
      content.startsWith(
        'POSTGRES_PASSWORD=keep-me\nELSYNC_BIND_HOST=100.64.0.10\nWEB_PORT=18080\n',
      ),
    ).toBe(true);
    const env = parseEnv(envFile);
    expect(env.get('POSTGRES_PASSWORD')).toBe('keep-me');
    expect(env.get('ELSYNC_BIND_HOST')).toBe('100.64.0.10');
    expect(env.get('WEB_PORT')).toBe('18080');
    for (const key of KEYS) expect(env.has(key), key).toBe(true);
    expect(content.match(/^POSTGRES_PASSWORD=/gm)).toHaveLength(1);
  });

  it('отклоняет неизвестные аргументы и относительный ELSYNC_FS_ROOTS', () => {
    const root = makeRepo();
    expect(runBootstrap(root, 'bash', ['--bogus']).status).not.toBe(0);

    const res = spawnSync('bash', [join(root, 'scripts', 'bootstrap.sh'), '--only-env', '--yes'], {
      env: {
        PATH: process.env['PATH'] ?? '/usr/bin:/bin',
        HOME: root,
        ELSYNC_FS_ROOTS: 'relative/dir',
      },
      encoding: 'utf8',
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('абсолютным путём');
    expect(existsSync(join(root, '.env'))).toBe(false);
  });
});
