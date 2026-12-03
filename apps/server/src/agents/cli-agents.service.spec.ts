import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import {
  CliAgentsService,
  discoverClaudeBinary,
  discoverCliBinary,
  discoverGeminiBinary,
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

      // Каталог разворачивается в реальный путь (на macOS tmpdir — ссылка /var → /private/var).
      expect(discoverClaudeBinary(`${nonExec}${path.delimiter}${execDir}`)).toBe(
        path.join(realpathSync(execDir), 'claude'),
      );
      expect(discoverClaudeBinary(nonExec)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('discoverGeminiBinary: временный каталог fnm (ссылка) → постоянный путь установки', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'elsync-cli-fnm-'));
    try {
      const { mkdir, symlink } = await import('node:fs/promises');
      const installBin = path.join(dir, 'node-versions', 'v24', 'installation', 'bin');
      await mkdir(installBin, { recursive: true });
      const gemini = path.join(installBin, 'gemini');
      await writeFile(gemini, '#!/usr/bin/env node\n', 'utf8');
      await chmod(gemini, 0o755);
      // fnm кладёт в PATH `fnm_multishells/<pid>/bin` — ссылку на установку, живущую до конца оболочки.
      const multishell = path.join(dir, 'fnm_multishells', '42699_1');
      await mkdir(path.dirname(multishell), { recursive: true });
      await symlink(path.join(dir, 'node-versions', 'v24', 'installation'), multishell);

      const found = discoverGeminiBinary(path.join(multishell, 'bin'));
      expect(found).toBe(path.join(realpathSync(installBin), 'gemini'));
      expect(found).not.toContain('fnm_multishells');
      expect(discoverCliBinary('gemini', path.join(dir, 'nope'))).toBeNull();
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
      tenantId: 'owner',
      type: 'CLAUDE_CLI',
      binPath: '/usr/local/bin/claude',
      version: null,
      isDefault: true,
      authMode: 'subscription_login',
      secretId: null,
      secret: null,
      localProviderId: null,
      localModelId: null,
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
      const res = await svc.check('owner', agentRow.id, { userId: 'u1' });

      expect(res.ok).toBe(true);
      expect(res.version).toBe('2.1.330');
      expect(res.agent.lastCheckOk).toBe(true);
      expect(capturedEnv?.['ELSYNC_MASTER_KEY']).toBeUndefined();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'owner',
          actor: { userId: 'u1' },
          action: 'cli_agent.check',
        }),
        expect.anything(),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe('patch authMode = local_provider', () => {
    const PROVIDER_ID = '01937a5e-0001-7000-8000-0000000000aa';
    const agentRow = {
      id: '01937a5e-0001-7000-8000-000000000002',
      tenantId: 'owner',
      type: 'CLAUDE_CLI',
      binPath: '/usr/local/bin/claude',
      version: null,
      isDefault: true,
      authMode: 'subscription_login',
      secretId: null,
      secret: null,
      localProviderId: null,
      localModelId: null,
      lastCheckAt: null,
      lastCheckOk: null,
      lastCheckOutput: null,
    };

    function makeSvc(provider: { type: string } | null, row: Record<string, unknown> = agentRow) {
      const prisma = {
        cliAgent: {
          findFirst: vi.fn(async () => row),
          updateMany: vi.fn(async () => ({ count: 0 })),
          update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
            ...row,
            ...data,
          })),
        },
        aiProvider: { findFirst: vi.fn(async () => provider) },
        $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
      } as unknown as PrismaService;
      const audit = { record: vi.fn(async () => {}) } as unknown as AuditService;
      return {
        svc: new CliAgentsService(prisma, audit, async () => ({ stdout: '', stderr: '' })),
        prisma,
      };
    }

    it('сохраняет провайдер LM Studio и модель', async () => {
      const { svc } = makeSvc({ type: 'LM_STUDIO' });
      const view = await svc.patch(
        'owner',
        agentRow.id,
        { authMode: 'local_provider', localProviderId: PROVIDER_ID, localModelId: 'qwen' },
        { userId: 'u1' },
      );
      expect(view).toMatchObject({
        authMode: 'local_provider',
        localProviderId: PROVIDER_ID,
        localModelId: 'qwen',
      });
    });

    it('без модели, с нелокальным провайдером или для Gemini CLI — ошибка', async () => {
      await expect(
        makeSvc({ type: 'LM_STUDIO' }).svc.patch(
          'owner',
          agentRow.id,
          { authMode: 'local_provider', localProviderId: PROVIDER_ID },
          {},
        ),
      ).rejects.toMatchObject({ code: 'CLI_LOCAL_MODEL_REQUIRED' });
      await expect(
        makeSvc({ type: 'ANTHROPIC' }).svc.patch(
          'owner',
          agentRow.id,
          { authMode: 'local_provider', localProviderId: PROVIDER_ID, localModelId: 'm' },
          {},
        ),
      ).rejects.toMatchObject({ code: 'CLI_LOCAL_PROVIDER_NOT_FOUND' });
      await expect(
        makeSvc({ type: 'LM_STUDIO' }, { ...agentRow, type: 'GEMINI_CLI' }).svc.patch(
          'owner',
          agentRow.id,
          { authMode: 'local_provider', localProviderId: PROVIDER_ID, localModelId: 'm' },
          {},
        ),
      ).rejects.toMatchObject({ code: 'CLI_LOCAL_PROVIDER_UNSUPPORTED' });
    });

    it('смена только модели проверяется против уже сохранённого провайдера', async () => {
      const { svc, prisma } = makeSvc(
        { type: 'OLLAMA' },
        {
          ...agentRow,
          authMode: 'local_provider',
          localProviderId: PROVIDER_ID,
          localModelId: 'a',
        },
      );
      const view = await svc.patch('owner', agentRow.id, { localModelId: 'b' }, {});
      expect(view.localModelId).toBe('b');
      expect(prisma.aiProvider.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: PROVIDER_ID, tenantId: 'owner' } }),
      );
    });
  });
});
