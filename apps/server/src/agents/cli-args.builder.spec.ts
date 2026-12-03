import { describe, expect, it } from 'vitest';
import {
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
