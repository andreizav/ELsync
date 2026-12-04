import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(here, '..');
const GUARD_SH = join(here, 'guard.sh');
const PRE_COMMIT = join(REPO_ROOT, '.githooks', 'pre-commit');
const COMMIT_MSG = join(REPO_ROOT, '.githooks', 'commit-msg');
const TOKEN_GUARD = join(REPO_ROOT, '.agents', 'hooks', 'token-guard.mjs');

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeGitRepo(branch = 'feat/test'): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'elsync-guard-')));
  roots.push(root);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, '.githooks'));
  mkdirSync(join(root, 'apps', 'server', 'src'), { recursive: true });
  mkdirSync(join(root, 'packages', 'shared', 'src'), { recursive: true });
  mkdirSync(join(root, 'docs'));
  copyFileSync(GUARD_SH, join(root, 'scripts', 'guard.sh'));
  copyFileSync(PRE_COMMIT, join(root, '.githooks', 'pre-commit'));
  copyFileSync(COMMIT_MSG, join(root, '.githooks', 'commit-msg'));
  chmodSync(join(root, 'scripts', 'guard.sh'), 0o755);
  chmodSync(join(root, '.githooks', 'pre-commit'), 0o755);
  chmodSync(join(root, '.githooks', 'commit-msg'), 0o755);

  writeFileSync(
    join(root, 'docs', 'v3-refactor-plan.md'),
    '- [ ] **V3-20 — MCP шлюз** (`feat/v3-p2-mcp-gateway`)\n  - Детали тикета\n- [ ] **V3-21 — Следующий**\n',
  );

  spawnSync('git', ['init', '-b', 'main'], { cwd: root });
  spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  spawnSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  writeFileSync(join(root, 'README.md'), '# test\n');
  spawnSync('git', ['add', 'README.md', 'docs/v3-refactor-plan.md'], { cwd: root });
  spawnSync('git', ['commit', '-m', 'chore: init'], { cwd: root });
  if (branch !== 'main') {
    spawnSync('git', ['checkout', '-b', branch], { cwd: root });
  }
  return root;
}

describe('scripts/guard.sh & hooks', () => {
  it('blocks staged .env and allows .env.example', () => {
    const root = makeGitRepo();
    writeFileSync(join(root, '.env'), 'SECRET=1\n');
    spawnSync('git', ['add', '-f', '.env'], { cwd: root });
    const fail = spawnSync('bash', ['scripts/guard.sh', 'check'], { cwd: root, encoding: 'utf8' });
    expect(fail.status).not.toBe(0);
    expect(fail.stderr).toContain('.env');

    spawnSync('git', ['reset', 'HEAD', '.env'], { cwd: root });
    rmSync(join(root, '.env'));
    writeFileSync(join(root, '.env.example'), 'SECRET=\n');
    spawnSync('git', ['add', '.env.example'], { cwd: root });
    const ok = spawnSync('bash', ['scripts/guard.sh', 'check'], { cwd: root, encoding: 'utf8' });
    expect(ok.status).toBe(0);
  });

  it('blocks banned APIs and V2 terms in newly added files', () => {
    const root = makeGitRepo();
    writeFileSync(
      join(root, 'apps', 'server', 'src', 'bad.ts'),
      "import { x } from 'gramjs';\nexport const y = x;\n",
    );
    const banned = spawnSync('bash', ['scripts/guard.sh', 'check'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(banned.status).not.toBe(0);

    writeFileSync(
      join(root, 'apps', 'server', 'src', 'bad.ts'),
      'export type X = PipelineDataPayload;\n',
    );
    const v2Term = spawnSync('bash', ['scripts/guard.sh', 'check'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(v2Term.status).not.toBe(0);
  });

  it('extracts only requested ticket slice via ticket subcommand', () => {
    const root = makeGitRepo();
    const res = spawnSync('bash', ['scripts/guard.sh', 'ticket', 'V3-20'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('V3-20 — MCP шлюз');
    expect(res.stdout).toContain('Детали тикета');
    expect(res.stdout).not.toContain('V3-21');
  });

  it('pre-commit blocks direct commits to main and commit-msg validates format', () => {
    const mainRepo = makeGitRepo('main');
    const blocked = spawnSync('bash', ['.githooks/pre-commit'], {
      cwd: mainRepo,
      encoding: 'utf8',
    });
    expect(blocked.status).not.toBe(0);

    const msgFile = join(mainRepo, 'MSG');
    writeFileSync(msgFile, 'bad message\n');
    expect(spawnSync('bash', ['.githooks/commit-msg', msgFile], { cwd: mainRepo }).status).not.toBe(
      0,
    );
    writeFileSync(msgFile, 'feat(scripts): V3-20 — add guard\n');
    expect(spawnSync('bash', ['.githooks/commit-msg', msgFile], { cwd: mainRepo }).status).toBe(0);
  });

  it('token-guard.mjs denies lockfiles and un-sliced spec, allows sliced spec', () => {
    const runHook = (args: Record<string, unknown>) => {
      const res = spawnSync(process.execPath, [TOKEN_GUARD], {
        input: JSON.stringify({ toolCall: { name: 'read_file', args } }),
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
      return JSON.parse(res.stdout) as { decision: string; reason?: string };
    };

    expect(runHook({ Path: '/repo/pnpm-lock.yaml' }).decision).toBe('deny');
    expect(runHook({ Path: '/repo/docs/spec.md' }).decision).toBe('deny');
    expect(runHook({ Path: '/repo/docs/spec.md', StartLine: 1, EndLine: 300 }).decision).toBe(
      'deny',
    );
    expect(runHook({ Path: '/repo/docs/spec.md', StartLine: 10, EndLine: 90 }).decision).toBe(
      'allow',
    );
    expect(runHook({ Path: '/repo/apps/server/src/main.ts' }).decision).toBe('allow');
  });
});
