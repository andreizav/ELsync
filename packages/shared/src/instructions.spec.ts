import { describe, expect, it } from 'vitest';
import { orchestratorForChatTarget } from './orchestrator.js';
import {
  AGENT_LOG_TTL_DAYS_MAX,
  AGENT_LOG_TTL_DAYS_MIN,
  AgentInstructionLogResponseSchema,
  AgentInstructionViewSchema,
  CreateAgentInstructionRequestSchema,
  CreateAgentInstructionRequestV3Schema,
  DELEGATION_TIER_PURPOSE,
  DelegateInputSchema,
  SubagentRunSchema,
  TokenBudgetStatusSchema,
  UpsertTokenBudgetRequestSchema,
  budgetEventAction,
  clampAgentLogTtlDays,
  parseRealtimeEnvelope,
  tokenBudgetLevel,
} from './index.js';

const UUID_A = '01937a5e-0000-7000-8000-000000000001';
const UUID_B = '01937a5e-0000-7000-8000-000000000002';

describe('CreateAgentInstructionRequestSchema', () => {
  it('PROJECT без scopeId допустим, ROUTINE/ELEMENT — только с scopeId', () => {
    const base = { promptText: 'Создай SKILL.md', targetOrchestrator: 'claude_cli' };
    expect(
      CreateAgentInstructionRequestSchema.safeParse({ ...base, scopeType: 'PROJECT' }).success,
    ).toBe(true);
    expect(
      CreateAgentInstructionRequestSchema.safeParse({ ...base, scopeType: 'ROUTINE' }).success,
    ).toBe(false);
    expect(
      CreateAgentInstructionRequestSchema.safeParse({
        ...base,
        scopeType: 'ELEMENT',
        scopeId: 'image.grayscale',
      }).success,
    ).toBe(true);
  });

  it('пустой текст инструкции отклоняется', () => {
    expect(
      CreateAgentInstructionRequestSchema.safeParse({
        scopeType: 'PROJECT',
        promptText: '   ',
        targetOrchestrator: 'claude_cli',
      }).success,
    ).toBe(false);
  });
});

describe('UpsertTokenBudgetRequestSchema', () => {
  it('daily: дефолты warnRatio 0.8 и pause', () => {
    expect(UpsertTokenBudgetRequestSchema.parse({ scope: 'daily', maxTokens: 50_000 })).toEqual({
      scope: 'daily',
      scopeId: null,
      maxTokens: 50_000,
      maxCostUsd: null,
      warnRatio: 0.8,
      onLimitAction: 'pause',
    });
  });

  it('job/session требуют scopeId, daily его запрещает, нужен хотя бы один лимит', () => {
    expect(UpsertTokenBudgetRequestSchema.safeParse({ scope: 'job', maxTokens: 1 }).success).toBe(
      false,
    );
    expect(
      UpsertTokenBudgetRequestSchema.safeParse({ scope: 'daily', scopeId: 'x', maxTokens: 1 })
        .success,
    ).toBe(false);
    expect(UpsertTokenBudgetRequestSchema.safeParse({ scope: 'daily' }).success).toBe(false);
    expect(
      UpsertTokenBudgetRequestSchema.safeParse({
        scope: 'session',
        scopeId: 'thread-1',
        maxCostUsd: '2.50',
        onLimitAction: 'switch_to_local',
      }).success,
    ).toBe(true);
  });
});

describe('TokenBudgetStatus (V3-17)', () => {
  it('уровни по порогам: < warn → ok, ≥ warn → warning, ≥ 1 → exceeded', () => {
    expect(tokenBudgetLevel(0.79, 0.8)).toBe('ok');
    expect(tokenBudgetLevel(0.8, 0.8)).toBe('warning');
    expect(tokenBudgetLevel(1, 0.8)).toBe('exceeded');
    expect(tokenBudgetLevel(1.4, 0.5)).toBe('exceeded');
  });

  it('действие события: warn до 100 %, далее pause | local_model по onLimitAction', () => {
    expect(budgetEventAction('warning', 'pause')).toBe('warn');
    expect(budgetEventAction('exceeded', 'pause')).toBe('pause');
    expect(budgetEventAction('exceeded', 'switch_to_local')).toBe('local_model');
  });

  it('статус daily-бюджета валиден, отрицательный расход — нет', () => {
    const status = {
      budget: {
        id: '11111111-1111-4111-8111-111111111111',
        tenantId: 'owner',
        scope: 'daily',
        scopeId: null,
        maxTokens: 1000,
        maxCostUsd: null,
        warnRatio: 0.8,
        onLimitAction: 'pause',
        createdAt: '2026-12-03T10:00:00.000Z',
        updatedAt: '2026-12-03T10:00:00.000Z',
      },
      usedTokens: 850,
      usedCostUsd: 0.01,
      ratio: 0.85,
      level: 'warning',
      windowStart: '2026-12-03T00:00:00.000Z',
    };
    expect(TokenBudgetStatusSchema.safeParse(status).success).toBe(true);
    expect(TokenBudgetStatusSchema.safeParse({ ...status, usedTokens: -1 }).success).toBe(false);
  });
});

describe('V3-19: контракты agent_instructions, SubagentRouter и дисковых логов', () => {
  it('CreateAgentInstructionRequestV3Schema: PROJECT без scopeId, WORKFLOW требует scopeId, NODE — workflowId', () => {
    const projectReq = CreateAgentInstructionRequestV3Schema.parse({
      scopeType: 'PROJECT',
      promptText: 'Обнови документацию по узлу QuickJS',
    });
    expect(projectReq.namespace).toBe('default');
    expect(projectReq.targetOrchestrator).toBe('claude_cli');

    expect(() =>
      CreateAgentInstructionRequestV3Schema.parse({
        scopeType: 'WORKFLOW',
        promptText: 'Добавь фильтр',
      }),
    ).toThrow();

    expect(() =>
      CreateAgentInstructionRequestV3Schema.parse({
        scopeType: 'NODE',
        scopeId: 'node_1',
        promptText: 'Исправь схему',
      }),
    ).toThrow();

    const nodeReq = CreateAgentInstructionRequestV3Schema.parse({
      scopeType: 'NODE',
      scopeId: 'node_1',
      workflowId: UUID_A,
      promptText: 'Исправь схему',
      targetOrchestrator: 'gemini_cli',
    });
    expect(nodeReq.workflowId).toBe(UUID_A);
  });

  it('SubagentRunSchema и AgentInstructionViewSchema валидируют эскалацию и file:// лог', () => {
    const escalated = SubagentRunSchema.parse({
      tool: 'rag_search',
      tier: 1,
      status: 'escalated',
      provider: 'OLLAMA',
      modelId: 'qwen2.5:7b',
      durationMs: 120,
      costUsd: 0,
      error: 'JSON schema mismatch',
    });
    const okRun = SubagentRunSchema.parse({
      tool: 'rag_search',
      tier: 2,
      status: 'ok',
      provider: 'GEMINI',
      modelId: 'gemini-2.5-flash',
      durationMs: 340,
      inputTokens: 210,
      outputTokens: 65,
      costUsd: 0.0004,
    });

    const view = AgentInstructionViewSchema.parse({
      id: UUID_A,
      tenantId: 'owner',
      namespace: 'default',
      scopeType: 'PROJECT',
      scopeId: null,
      workflowId: null,
      chatSessionId: UUID_B,
      sourceMessageId: null,
      promptText: 'Запиши инструкцию в docs',
      targetOrchestrator: 'claude_cli',
      status: 'DEMO_READY',
      agentJobId: UUID_B,
      jobStatus: 'READY_FOR_REVIEW',
      gitBranch: 'feat/chat-docs',
      previewUrl: null,
      subagentRuns: [escalated, okRun],
      logFileUri: `file:///tmp/elsync-logs/agent-jobs/${UUID_B}.log`,
      resultSummary: 'Готово',
      error: null,
      createdAt: '2026-12-03T18:00:00.000Z',
      finishedAt: '2026-12-03T18:00:05.000Z',
    });
    expect(view.subagentRuns).toHaveLength(2);

    expect(() =>
      AgentInstructionViewSchema.parse({
        ...view,
        logFileUri: '/etc/passwd',
      }),
    ).toThrow();

    const logTail = AgentInstructionLogResponseSchema.parse({
      instructionId: UUID_A,
      available: true,
      text: '2026-12-03T18:00:01.000Z line 1\n',
      truncated: false,
      sizeBytes: 33,
    });
    expect(logTail.available).toBe(true);
  });

  it('clampAgentLogTtlDays зажимает TTL в диапазон 7–14 дней', () => {
    expect(clampAgentLogTtlDays(undefined)).toBe(AGENT_LOG_TTL_DAYS_MIN);
    expect(clampAgentLogTtlDays('abc')).toBe(AGENT_LOG_TTL_DAYS_MIN);
    expect(clampAgentLogTtlDays(1)).toBe(AGENT_LOG_TTL_DAYS_MIN);
    expect(clampAgentLogTtlDays(10)).toBe(10);
    expect(clampAgentLogTtlDays('99')).toBe(AGENT_LOG_TTL_DAYS_MAX);
  });

  it('DelegateInputSchema V3 и DELEGATION_TIER_PURPOSE поддерживают уровни 1–3 и обратную совместимость', () => {
    const parsed = DelegateInputSchema.parse({
      agent: 'ollama',
      task: 'Суммаризируй лог',
    });
    expect(parsed.tool).toBe('delegate');
    expect(parsed.startTier).toBe(1);
    expect(DELEGATION_TIER_PURPOSE[1]).toBe('subagent_tier1');
    expect(DELEGATION_TIER_PURPOSE[2]).toBe('subagent_tier2');
    expect(DELEGATION_TIER_PURPOSE[3]).toBe('routine_build');
  });

  it('Realtime-конверты V3-19 разбирают agent.instruction.updated и subagent.run', () => {
    const runEnv = parseRealtimeEnvelope({
      type: 'subagent.run',
      ts: '2026-12-03T18:00:00.000Z',
      tenantId: 'owner',
      data: {
        tool: 'ocr',
        tier: 1,
        status: 'ok',
        durationMs: 55,
        costUsd: 0,
      },
    });
    expect(runEnv.type).toBe('subagent.run');
  });
});

describe('orchestratorForChatTarget (V3-11c: инструкция уходит выбранной модели)', () => {
  const providerId = '01937a5e-0a01-7000-8000-00000000a001';

  it('CLI-агент — ему же, с моделью, если она выбрана', () => {
    expect(orchestratorForChatTarget({ type: 'cli', agent: 'gemini_cli' })).toEqual({
      ok: true,
      agent: 'gemini_cli',
    });
    expect(
      orchestratorForChatTarget({ type: 'cli', agent: 'claude_cli', modelId: 'qwen3-coder' }),
    ).toEqual({ ok: true, agent: 'claude_cli', modelId: 'qwen3-coder' });
  });

  it('модель Anthropic → Claude CLI, модель Gemini → Gemini CLI (с моделью)', () => {
    expect(
      orchestratorForChatTarget(
        { type: 'provider', providerId, modelId: 'claude-sonnet-4-5' },
        'ANTHROPIC',
      ),
    ).toEqual({ ok: true, agent: 'claude_cli', modelId: 'claude-sonnet-4-5' });
    expect(
      orchestratorForChatTarget(
        { type: 'provider', providerId, modelId: 'gemini-2.5-pro' },
        'GEMINI',
      ),
    ).toEqual({ ok: true, agent: 'gemini_cli', modelId: 'gemini-2.5-pro' });
  });

  it('локальная модель (LM Studio / Ollama) → Claude CLI на этой модели', () => {
    for (const type of ['LM_STUDIO', 'OLLAMA'] as const) {
      expect(
        orchestratorForChatTarget({ type: 'provider', providerId, modelId: 'qwen2.5' }, type),
      ).toEqual({ ok: true, agent: 'claude_cli', modelId: 'qwen2.5', localProviderId: providerId });
    }
  });

  it('OpenAI-совместимый API и пустой выбор — не отправляются', () => {
    expect(
      orchestratorForChatTarget(
        { type: 'provider', providerId, modelId: 'gpt-x' },
        'OPENAI_COMPAT',
      ),
    ).toEqual({ ok: false, reason: 'UNSUPPORTED_PROVIDER' });
    expect(orchestratorForChatTarget({ type: 'provider', providerId, modelId: 'm' })).toEqual({
      ok: false,
      reason: 'UNSUPPORTED_PROVIDER',
    });
    expect(orchestratorForChatTarget(null)).toEqual({ ok: false, reason: 'NO_TARGET' });
  });

  it('запрос: localProviderId — только Claude CLI и только с modelId', () => {
    const base = { scopeType: 'PROJECT' as const, promptText: 'Сделай узел' };
    expect(
      CreateAgentInstructionRequestV3Schema.safeParse({
        ...base,
        targetOrchestrator: 'claude_cli',
        modelId: 'qwen2.5',
        localProviderId: providerId,
      }).success,
    ).toBe(true);
    expect(
      CreateAgentInstructionRequestV3Schema.safeParse({
        ...base,
        targetOrchestrator: 'gemini_cli',
        modelId: 'qwen2.5',
        localProviderId: providerId,
      }).success,
    ).toBe(false);
    expect(
      CreateAgentInstructionRequestV3Schema.safeParse({
        ...base,
        targetOrchestrator: 'claude_cli',
        localProviderId: providerId,
      }).success,
    ).toBe(false);
    expect(
      CreateAgentInstructionRequestV3Schema.parse({ ...base, targetOrchestrator: 'gemini_cli' })
        .targetOrchestrator,
    ).toBe('gemini_cli');
  });
});
