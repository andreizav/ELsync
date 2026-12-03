import { describe, expect, it } from 'vitest';
import {
  AGENT_LOG_TTL_DAYS_MAX,
  AGENT_LOG_TTL_DAYS_MIN,
  AgentInstructionLogResponseSchema,
  AgentInstructionViewSchema,
  CreateAgentInstructionRequestV3Schema,
  DELEGATION_TIER_PURPOSE,
  DelegateInputSchema,
  SubagentRunSchema,
  clampAgentLogTtlDays,
  parseRealtimeEnvelope,
} from './index.js';

const UUID_A = '01937a5e-0000-7000-8000-000000000001';
const UUID_B = '01937a5e-0000-7000-8000-000000000002';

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
