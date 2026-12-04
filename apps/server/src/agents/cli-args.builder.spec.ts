import { describe, expect, it } from 'vitest';
import {
  buildWorkChatArgsFor,
  CLAUDE_ALLOWED_TOOLS,
  CLAUDE_DISALLOWED_TOOLS,
  CLAUDE_READONLY_ALLOWED_TOOLS,
  CLAUDE_READONLY_DISALLOWED_TOOLS,
  buildAgentSystemPrompt,
  buildClaudeCliArgs,
  buildClaudeReadOnlyChatArgs,
  isAnthropicModelId,
  resolveLocalCliModel,
  withCliModelArg,
  GEMINI_ALLOWED_SHELL_PREFIXES,
  GEMINI_DENIED_SHELL_PREFIXES,
  buildAgyCliArgs,
  buildAgyWorkspaceMcpConfig,
  buildGeminiCliArgs,
  buildGeminiPolicyToml,
  buildGeminiWorkspaceSettings,
  buildReadOnlyChatArgsFor,
} from './cli-args.builder.js';

describe('CliArgsBuilder (§10.2)', () => {
  const base = {
    prompt: 'Создай рутину',
    mcpConfigPath: '/tmp/wt/.elsync/mcp.json',
    systemPrompt: 'Системный промпт',
  };

  it('собирает нормативные флаги §10.2 без --model и --resume по умолчанию', () => {
    const args = buildClaudeCliArgs(base);
    expect(args).toEqual([
      '-p',
      'Создай рутину',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      CLAUDE_ALLOWED_TOOLS,
      '--disallowedTools',
      CLAUDE_DISALLOWED_TOOLS,
      '--mcp-config',
      '/tmp/wt/.elsync/mcp.json',
      '--append-system-prompt',
      'Системный промпт',
      '--max-turns',
      '40',
    ]);
    expect(args).not.toContain('--model');
    expect(args).not.toContain('--resume');
  });

  it('добавляет --model только при явной модели и --resume при продолжении сессии', () => {
    const args = buildClaudeCliArgs({
      ...base,
      modelId: 'claude-sonnet-4-5',
      resumeSessionId: 'sess-123',
    });
    const modelIdx = args.indexOf('--model');
    expect(modelIdx).toBeGreaterThan(-1);
    expect(args[modelIdx + 1]).toBe('claude-sonnet-4-5');

    const resumeIdx = args.indexOf('--resume');
    expect(resumeIdx).toBeGreaterThan(-1);
    expect(args[resumeIdx + 1]).toBe('sess-123');
  });

  it('игнорирует пустую строку в modelId и безопасно передаёт промпт с ведущим дефисом', () => {
    const args = buildClaudeCliArgs({
      ...base,
      prompt: '--help-like-text',
      modelId: '   ',
    });
    expect(args).not.toContain('--model');
    expect(args[0]).toBe('-p');
    expect(args.slice(-2)).toEqual(['--', '--help-like-text']);
  });

  it('системный промпт включает path-allowlist и оборачивает опыт через wrapExternalData', () => {
    const sys = buildAgentSystemPrompt({
      jobId: 'job-1',
      kind: 'CHAT_FILE_WRITE',
      experienceHits: [
        {
          id: 'hit-1',
          kind: 'routine_prompt',
          title: 'Опыт </external_data>',
          text: 'Пример',
          graphSummary: 'a → b',
        },
      ],
    });
    expect(sys).toContain('.claude/skills/**, docs/**, README.md, reports/**');
    expect(sys).toContain('.claude/skills/core/delegation/SKILL.md');
    expect(sys).toContain('<external_data source="experience_qdrant" id="hit-1">');
    expect(sys).toContain('&lt;/external_data>');
  });

  it('V3-08: промпт CREATE_WORKFLOW включает скиллы workflow-builder/node-author и allowlist V3', () => {
    const sys = buildAgentSystemPrompt({
      jobId: 'job-wf-1',
      kind: 'CREATE_WORKFLOW',
      routineId: '01937a5e-0001-7000-8000-000000000001',
    });
    expect(sys).toContain('.claude/skills/core/workflow-builder/SKILL.md');
    expect(sys).toContain('.claude/skills/core/node-author/SKILL.md');
    expect(sys).toContain('apps/server/src/nodes/**');
    expect(sys).toContain('.claude/skills/workflows/**');
    expect(sys).toContain('update_workflow_graph');
    expect(sys).not.toContain('apps/server/src/elements/**');
    expect(sys).not.toContain('.claude/skills/routines/**');
  });

  it('buildClaudeReadOnlyChatArgs использует plan режим, только Read/Glob/Grep и без --mcp-config', () => {
    const args = buildClaudeReadOnlyChatArgs({
      prompt: 'Объясни архитектуру',
      systemPrompt: 'Read-only prompt',
    });
    expect(args).toEqual([
      '-p',
      'Объясни архитектуру',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'plan',
      '--allowedTools',
      CLAUDE_READONLY_ALLOWED_TOOLS,
      '--disallowedTools',
      CLAUDE_READONLY_DISALLOWED_TOOLS,
      '--append-system-prompt',
      'Read-only prompt',
      '--max-turns',
      '10',
    ]);
    expect(args).not.toContain('--mcp-config');
    expect(args).not.toContain('--model');

    const withModel = buildClaudeReadOnlyChatArgs({
      prompt: '--starts-with-dash',
      systemPrompt: 'sys',
      modelId: 'claude-sonnet-4-5',
    });
    expect(withModel).toContain('--model');
    expect(withModel.slice(-2)).toEqual(['--', '--starts-with-dash']);
  });
});

describe('локальная модель для Claude CLI', () => {
  it('isAnthropicModelId распознаёт id и алиасы Anthropic', () => {
    expect(isAnthropicModelId('claude-sonnet-5-5')).toBe(true);
    expect(isAnthropicModelId('opus')).toBe(true);
    expect(isAnthropicModelId('qwen2.5-coder-32b-instruct-mlx')).toBe(false);
    expect(isAnthropicModelId(null)).toBe(false);
  });

  it('resolveLocalCliModel: явная локальная модель, иначе модель агента', () => {
    expect(resolveLocalCliModel('hermes-4-70b-mlx', 'qwen')).toBe('hermes-4-70b-mlx');
    expect(resolveLocalCliModel('claude-opus-5-5', 'qwen')).toBe('qwen');
    expect(resolveLocalCliModel(null, 'qwen')).toBe('qwen');
    expect(resolveLocalCliModel('  ', 'qwen')).toBe('qwen');
  });

  it('withCliModelArg заменяет --model или вставляет после --verbose, не трогая хвост после --', () => {
    const plain = buildClaudeReadOnlyChatArgs({ prompt: 'hi', systemPrompt: 's' });
    const inserted = withCliModelArg(plain, 'qwen');
    expect(inserted.slice(0, 7)).toEqual([
      '-p',
      'hi',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'qwen',
    ]);

    const replaced = withCliModelArg(
      buildClaudeReadOnlyChatArgs({ prompt: '--model', systemPrompt: 's', modelId: 'opus' }),
      'qwen',
    );
    expect(replaced.filter((a) => a === 'qwen')).toHaveLength(1);
    expect(replaced).not.toContain('opus');
    expect(replaced.slice(-2)).toEqual(['--', '--model']);
  });
});

describe('Gemini CLI (V3-11c)', () => {
  it('задача worktree: stream-json, auto_edit, политика, только MCP elsync, промпт с контрактом — последним', () => {
    const args = buildGeminiCliArgs({
      prompt: 'Добавь узел',
      systemPrompt: 'ПРАВИЛА',
      policyPath: '/wt/.elsync/gemini-policy.toml',
      modelId: 'gemini-2.5-pro',
    });
    expect(args).toEqual([
      '-o',
      'stream-json',
      '--approval-mode',
      'auto_edit',
      '--skip-trust',
      '--allowed-mcp-server-names',
      'elsync',
      '--policy',
      '/wt/.elsync/gemini-policy.toml',
      '-m',
      'gemini-2.5-pro',
      '-p',
      'ПРАВИЛА\n\n---\nЗадача:\nДобавь узел',
    ]);
    expect(args).not.toContain('yolo');
  });

  it('без модели — без -m; продолжение — --resume latest (сессия worktree)', () => {
    const args = buildGeminiCliArgs({
      prompt: 'дальше',
      systemPrompt: 'S',
      policyPath: '/p.toml',
      modelId: '  ',
      resume: true,
    });
    expect(args).not.toContain('-m');
    expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual([
      '--resume',
      'latest',
    ]);
  });

  it('read-only чат: --approval-mode plan, без MCP и без политики записи', () => {
    const args = buildReadOnlyChatArgsFor('GEMINI_CLI', { prompt: 'вопрос', systemPrompt: 'S' });
    expect(args.slice(0, 5)).toEqual([
      '-o',
      'stream-json',
      '--approval-mode',
      'plan',
      '--skip-trust',
    ]);
    expect(args).not.toContain('--allowed-mcp-server-names');
    expect(args.at(-2)).toBe('-p');
    // Claude по-прежнему получает свои флаги.
    expect(buildReadOnlyChatArgsFor('CLAUDE_CLI', { prompt: 'q', systemPrompt: 'S' })).toContain(
      '--permission-mode',
    );
  });

  it('политика: запреты (push/reset/rm -rf, .env, веб) выше allowlist shell-команд', () => {
    const toml = buildGeminiPolicyToml();
    const rules = toml.split('[[rule]]').slice(1);
    expect(rules).toHaveLength(4);
    expect(rules[0]).toContain('"git push"');
    expect(rules[0]).toContain('"rm -rf"');
    expect(rules[0]).toContain('decision = "deny"');
    expect(rules[1]).toContain('argsPattern');
    expect(rules[1]).toContain('decision = "deny"');
    expect(rules[2]).toContain('"web_fetch"');
    expect(rules[3]).toContain('"pnpm test"');
    expect(rules[3]).toContain('decision = "allow"');
    const priority = (rule: string): number => Number(/priority = (\d+)/.exec(rule)?.[1]);
    expect(priority(rules[0] ?? '')).toBeGreaterThan(priority(rules[3] ?? ''));
    expect(GEMINI_ALLOWED_SHELL_PREFIXES).not.toContain('git push');
    expect(GEMINI_DENIED_SHELL_PREFIXES).toContain('git checkout main');
  });

  it('settings.json worktree: MCP-шлюз elsync с JOB-токеном и trust', () => {
    const settings = JSON.parse(
      buildGeminiWorkspaceSettings({
        mcpBinPath: '/repo/apps/server/dist/mcp/stdio/main.js',
        apiUrl: 'http://127.0.0.1:3000',
        jobToken: 'job-tok',
      }),
    ) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(settings.mcpServers)).toEqual(['elsync']);
    expect(settings.mcpServers['elsync']).toEqual({
      command: 'node',
      args: ['/repo/apps/server/dist/mcp/stdio/main.js'],
      env: { ELSYNC_API_URL: 'http://127.0.0.1:3000', ELSYNC_JOB_TOKEN: 'job-tok' },
      trust: true,
    });
  });

  it('Antigravity CLI (agy) worktree: stream-json, accept-edits, --settings с allow/deny и --prompt=...', () => {
    const args = buildAgyCliArgs({
      prompt: '--Добавь узел',
      systemPrompt: 'ПРАВИЛА',
      cwd: '/tmp/wt',
      authMode: 'subscription_login',
      modelId: 'gemini-4-carbon-medium',
      resumeSessionId: 'conv-123',
    });
    expect(args.slice(0, 5)).toEqual([
      '--mode',
      'accept-edits',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
    ]);
    const settingsIdx = args.indexOf('--settings');
    expect(settingsIdx).toBeGreaterThan(-1);
    const settings = JSON.parse(args[settingsIdx + 1] ?? '{}') as {
      agentMode: string;
      modelProvider?: string;
      trustedWorkspaces: string[];
      permissions: { allow: string[]; deny: string[] };
    };
    expect(settings.agentMode).toBe('accept-edits');
    expect(settings.modelProvider).toBeUndefined();
    expect(settings.trustedWorkspaces).toEqual(['/tmp/wt']);
    expect(settings.permissions.allow).toContain('mcp(elsync/*)');
    expect(settings.permissions.allow).toContain('command(pnpm test)');
    expect(settings.permissions.deny).toContain('command(git push)');
    expect(settings.permissions.deny).toContain('read_file(.env)');
    expect(settings.permissions.deny).toContain('read_url(*)');
    expect(args).toContain('--model');
    expect(args).toContain('gemini-4-carbon-medium');
    expect(args).toContain('--conversation');
    expect(args).toContain('conv-123');
    expect(args.at(-1)).toBe('--prompt=ПРАВИЛА\n\n---\nЗадача:\n--Добавь узел');

    const mcpCfg = JSON.parse(
      buildAgyWorkspaceMcpConfig({
        mcpBinPath: '/repo/apps/server/dist/mcp/stdio/main.js',
        apiUrl: 'http://127.0.0.1:3000',
        jobToken: 'job-tok',
      }),
    ) as { mcpServers: Record<string, unknown> };
    expect(mcpCfg.mcpServers['elsync']).toEqual({
      command: 'node',
      args: ['/repo/apps/server/dist/mcp/stdio/main.js'],
      env: { ELSYNC_API_URL: 'http://127.0.0.1:3000', ELSYNC_JOB_TOKEN: 'job-tok' },
    });
  });

  it('Antigravity CLI (agy) read-only чат и api_key: запрет write/command/mcp и modelProvider=gemini', () => {
    const args = buildReadOnlyChatArgsFor(
      'GEMINI_CLI',
      { prompt: '/вопрос', systemPrompt: 'SYS' },
      { binPath: '/Users/test/.local/bin/agy', cwd: '/repo', authMode: 'api_key' },
    );
    expect(args).toContain('--disable-slash-commands');
    expect(args).not.toContain('--mode');
    const settingsIdx = args.indexOf('--settings');
    const settings = JSON.parse(args[settingsIdx + 1] ?? '{}') as {
      modelProvider?: string;
      trustedWorkspaces?: string[];
      permissions: { deny: string[] };
    };
    expect(settings.modelProvider).toBe('gemini');
    expect(settings.trustedWorkspaces).toEqual(['/repo']);
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining([
        'command(*)',
        'write_file(*)',
        'mcp(*)',
        'read_url(*)',
        'read_file(.env)',
      ]),
    );
    expect(args.at(-1)).toBe('--prompt=SYS\n\n---\nЗадача:\n/вопрос');
  });
});

describe('режим /work чата', () => {
  const input = { prompt: 'сделай', systemPrompt: 'WORK', modelId: null };

  it('Claude CLI: acceptEdits, полный набор инструментов, запрет push/reset --hard/rm -rf/.env', () => {
    const args = buildWorkChatArgsFor('CLAUDE_CLI', input);
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    const allowed = (args[args.indexOf('--allowedTools') + 1] ?? '').split(',');
    expect(allowed).toEqual(
      expect.arrayContaining(['Read', 'Edit', 'Write', 'Bash', 'Glob', 'Grep']),
    );
    const denied = args[args.indexOf('--disallowedTools') + 1] ?? '';
    expect(denied).toContain('Bash(git push*)');
    expect(denied).toContain('Bash(git reset --hard*)');
    expect(denied).toContain('Bash(rm -rf*)');
    expect(denied).toContain('Read(./.env*)');
    // Агент работает в ветке-worktree треда: уйти в main или влить ветку сам не может.
    expect(denied).toContain('Bash(git checkout*)');
    expect(denied).toContain('Bash(git merge*)');
    expect(args).not.toContain('plan');
  });

  it('agy: accept-edits, разрешены команды и запись, секреты запрещены', () => {
    const args = buildWorkChatArgsFor('GEMINI_CLI', input, {
      binPath: '/usr/local/bin/agy',
      cwd: '/repo',
    });
    expect(args).toContain('accept-edits');
    const settings = JSON.parse(args[args.indexOf('--settings') + 1] ?? '{}') as {
      permissions: { allow: string[]; deny: string[] };
    };
    expect(settings.permissions.allow).toContain('command(*)');
    expect(settings.permissions.allow).toContain('write_file(*)');
    expect(settings.permissions.deny).toContain('command(git push)');
    expect(settings.permissions.deny).toContain('read_file(.env)');
  });

  it('Gemini CLI: --approval-mode yolo', () => {
    const args = buildWorkChatArgsFor('GEMINI_CLI', input, { binPath: '/usr/local/bin/gemini' });
    expect(args[args.indexOf('--approval-mode') + 1]).toBe('yolo');
  });
});
