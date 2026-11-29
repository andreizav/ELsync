import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import {
  CliAgentsService,
  discoverClaudeBinary,
  extractCliVersion,
  type CliVersionExecutor,
} from './cli-agents.service.js';

describe('CliAgentsService', () => {
  it('discoverClaudeBinary находит исполняемый claude на PATH и пропускает неисполняемый', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'elsync-cli-disc-'));
    try {
      const nonExec = path.join(dir, 'nonexec');
      const execDir = path.join(dir, 'exec');
      const { mkdir } = await import('node:fs/promises');
      await mkdir(nonExec);
      await mkdir(execDir);
      await writeFile(path.join(nonExec, 'claude'), '#!/bin/sh\n', 'utf8');
      const realClaude = path.join(execDir, 'claude');
      await writeFile(realClaude, '#!/bin/sh\necho 2.1.330\n', 'utf8');
      await chmod(realClaude, 0o755);

      expect(discoverClaudeBinary(`${nonExec}${path.delimiter}${execDir}`)).toBe(realClaude);
      expect(discoverClaudeBinary(nonExec)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('extractCliVersion достаёт semver из вывода --version', () => {
    expect(extractCliVersion('2.1.330 (Claude Code)\n')).toBe('2.1.330');
    expect(extractCliVersion('claude-v1.0.0-beta.1')).toBe('1.0.0-beta.1');
    expect(extractCliVersion('   ')).toBeNull();
  });

  it('check запускает --version с очищенным env, сохраняет результат и пишет AuditLog', async () => {
    let capturedEnv: NodeJS.ProcessEnv | undefined;
    const execMock: CliVersionExecutor = async (_bin, args, opts) => {
      expect(args).toEqual(['--version']);
      capturedEnv = opts.env;
      return { stdout: '2.1.330 (Claude Code)\n', stderr: '' };
    };

    const agentRow = {
      id: '01937a5e-0001-7000-8000-000000000001',
      tenantId: 'local',
      type: 'CLAUDE_CLI',
      binPath: '/usr/local/bin/claude',
      version: null,
      isDefault: true,
      authMode: 'subscription_login',
      secretId: null,
      secret: null,
      lastCheckAt: null,
      lastCheckOk: null,
      lastCheckOutput: null,
    };

    const prisma = {
      cliAgent: {
        findFirst: vi.fn(async () => agentRow),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...agentRow,
          ...data,
        })),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
    } as unknown as PrismaService;

    const audit = { record: vi.fn(async () => {}) } as unknown as AuditService;

    vi.stubEnv('ELSYNC_MASTER_KEY', 'should-not-leak');
    try {
      const svc = new CliAgentsService(prisma, audit, execMock);
      const res = await svc.check('local', agentRow.id, { userId: 'u1' });

      expect(res.ok).toBe(true);
      expect(res.version).toBe('2.1.330');
      expect(res.agent.lastCheckOk).toBe(true);
      expect(capturedEnv?.['ELSYNC_MASTER_KEY']).toBeUndefined();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'local',
          actor: { userId: 'u1' },
          action: 'cli_agent.check',
        }),
        expect.anything(),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
