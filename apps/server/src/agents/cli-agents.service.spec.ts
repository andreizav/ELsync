import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import {
  CliAgentsService,
  discoverAgyBinary,
  discoverClaudeBinary,
  discoverCliBinary,
  discoverGeminiBinary,
  extractCliVersion,
  isAgyBinary,
  parseAgyModelsOutput,
  readClaudeModelCatalog,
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

  it('discoverGeminiBinary предпочитает Antigravity CLI (agy) над устаревшим gemini', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'elsync-cli-agy-'));
    try {
      const { mkdir } = await import('node:fs/promises');
      const geminiDir = path.join(dir, 'fnm');
      const agyDir = path.join(dir, 'local-bin');
      await mkdir(geminiDir, { recursive: true });
      await mkdir(agyDir, { recursive: true });
      const gemini = path.join(geminiDir, 'gemini');
      const agy = path.join(agyDir, 'agy');
      await writeFile(gemini, '#!/bin/sh\n', 'utf8');
      await writeFile(agy, '#!/bin/sh\n', 'utf8');
      await chmod(gemini, 0o755);
      await chmod(agy, 0o755);

      // Даже если каталог с legacy gemini идёт раньше в PATH, выбирается agy.
      const combinedPath = `${geminiDir}${path.delimiter}${agyDir}`;
      expect(discoverAgyBinary(combinedPath)).toBe(path.join(realpathSync(agyDir), 'agy'));
      expect(discoverGeminiBinary(combinedPath)).toBe(path.join(realpathSync(agyDir), 'agy'));
      expect(isAgyBinary('/Users/test/.local/bin/agy')).toBe(true);
      expect(isAgyBinary('/tmp/fake-agy.mjs')).toBe(true);
      expect(isAgyBinary('/usr/local/bin/gemini')).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('ensureDiscovered автоматически обновляет устаревший binPath=gemini на agy при subscription_login', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'elsync-cli-upg-'));
    try {
      const agy = path.join(dir, 'agy');
      await writeFile(agy, '#!/bin/sh\necho 1.5.20\n', 'utf8');
      await chmod(agy, 0o755);

      const updates: Array<Record<string, unknown>> = [];
      const prisma = {
        cliAgent: {
          findFirst: vi.fn(async ({ where }: { where: { type: string } }) =>
            where.type === 'GEMINI_CLI'
              ? {
                  id: 'gem-1',
                  binPath: '/opt/fnm/bin/gemini',
                  authMode: 'subscription_login',
                }
              : {
                  id: 'cl-1',
                  binPath: '/usr/local/bin/claude',
                  authMode: 'subscription_login',
                },
          ),
          update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
            updates.push(data);
            return data;
          }),
        },
      } as unknown as PrismaService;
      const audit = { record: vi.fn(async () => {}) } as unknown as AuditService;

      vi.stubEnv('PATH', dir);
      try {
        const svc = new CliAgentsService(prisma, audit);
        await svc.ensureDiscovered('owner');
        expect(updates).toEqual([
          expect.objectContaining({
            binPath: path.join(realpathSync(dir), 'agy'),
            version: null,
            lastCheckOk: null,
          }),
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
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

  describe('listModels — реальные модели CLI (agy models и каталог Claude CLI)', () => {
    it('parseAgyModelsOutput разбирает вывод agy models и отбрасывает спиннер', () => {
      const raw = [
        '\r⠋ Fetching available models...\rgemini-4-neon-high\tGemini 4 Neon (High)',
        'gemini-4-carbon-medium         Gemini 4 Carbon (Medium)',
        'gemini-4-neon-high\tДубликат',
        '',
      ].join('\n');
      expect(parseAgyModelsOutput(raw)).toEqual([
        { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' },
        { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)' },
      ]);
    });

    it('readClaudeModelCatalog читает свежий файл каталога (main перед overflow) и contextWindow', async () => {
      const home = await mkdtemp(path.join(tmpdir(), 'elsync-claude-cat-'));
      try {
        const { mkdir } = await import('node:fs/promises');
        const catDir = path.join(home, '.claude', 'cache', 'model-catalog');
        await mkdir(catDir, { recursive: true });
        await writeFile(
          path.join(catDir, 'old.json'),
          JSON.stringify({
            fetchedAt: 100,
            catalog: { config: { models: [{ id: 'old-model', name: 'Old', section: 'main' }] } },
          }),
          'utf8',
        );
        await writeFile(
          path.join(catDir, 'fresh.json'),
          JSON.stringify({
            fetchedAt: 200,
            catalog: {
              config: {
                models: [
                  {
                    id: 'claude-haiku-4-5',
                    name: 'Haiku 4.5',
                    section: 'overflow',
                    runtime: { max_input_tokens: 200_000 },
                  },
                  {
                    id: 'claude-opus-5-5',
                    name: 'Opus 5.5',
                    section: 'main',
                    runtime: { max_input_tokens: 1_000_000 },
                  },
                ],
              },
            },
          }),
          'utf8',
        );
        expect(await readClaudeModelCatalog(home)).toEqual([
          { id: 'claude-opus-5-5', displayName: 'Opus 5.5', contextWindow: 1_000_000 },
          { id: 'claude-haiku-4-5', displayName: 'Haiku 4.5', contextWindow: 200_000 },
        ]);
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    });

    it('listModels вызывает agy models и кэширует ответ на 60 с', async () => {
      let calls = 0;
      const execMock: CliVersionExecutor = async (_bin, args) => {
        expect(args).toEqual(['models']);
        calls += 1;
        return {
          stdout: 'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n',
          stderr: '',
        };
      };
      const prisma = {
        cliAgent: {
          findFirst: vi.fn(async () => ({
            id: 'gem-agy',
            tenantId: 'owner',
            type: 'GEMINI_CLI',
            binPath: '/Users/test/.local/bin/agy',
            authMode: 'subscription_login',
            lastCheckOk: true,
          })),
        },
      } as unknown as PrismaService;
      const audit = { record: vi.fn(async () => {}) } as unknown as AuditService;

      const svc = new CliAgentsService(prisma, audit, execMock);
      const first = await svc.listModels('owner', 'gem-agy');
      const second = await svc.listModels('owner', 'gem-agy');
      expect(first).toEqual([
        { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)' },
      ]);
      expect(second).toEqual(first);
      expect(calls).toBe(1);
    });
  });
});
