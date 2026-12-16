import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = resolve(process.cwd(), 'scripts/init-nuc-db.sh');

describe('scripts/init-nuc-db.sh — Intel NUC PostgreSQL isolation (T-004)', () => {
  it('--dry-run генерирует SQL изоляции elsync_db и platform_shared с отзывом прав PUBLIC', () => {
    const out = execFileSync('bash', [SCRIPT, '--dry-run'], { encoding: 'utf8' });

    expect(out).toContain('CREATE ROLE elsync_role LOGIN');
    expect(out).toContain('CREATE ROLE platform_shared_role LOGIN');
    expect(out).toContain('CREATE DATABASE elsync_db OWNER elsync_role');
    expect(out).toContain('CREATE DATABASE platform_shared OWNER platform_shared_role');
    expect(out).toContain('REVOKE ALL ON DATABASE elsync_db FROM PUBLIC;');
    expect(out).toContain('REVOKE ALL ON DATABASE platform_shared FROM PUBLIC;');
    expect(out).toContain('pg_isready -h 127.0.0.1 -p 5432');
  });

  it('без --dry-run требует пароли из окружения (Zero-Seed)', () => {
    let exitCode = 0;
    try {
      execFileSync('bash', [SCRIPT], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
        stdio: 'pipe',
      });
    } catch (err) {
      exitCode = (err as { status?: number }).status ?? 1;
    }
    expect(exitCode).toBe(2);
  });

  it('отклоняет небезопасные SQL-идентификаторы (код 64)', () => {
    let exitCode = 0;
    try {
      execFileSync('bash', [SCRIPT, '--dry-run'], {
        encoding: 'utf8',
        env: { ...process.env, ELSYNC_DB_NAME: 'elsync; DROP DATABASE postgres;--' },
        stdio: 'pipe',
      });
    } catch (err) {
      exitCode = (err as { status?: number }).status ?? 1;
    }
    expect(exitCode).toBe(64);
  });
});
