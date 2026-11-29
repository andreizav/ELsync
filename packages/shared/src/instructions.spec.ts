import { describe, expect, it } from 'vitest';
import {
  CreateAgentInstructionRequestSchema,
  UpsertTokenBudgetRequestSchema,
} from './instructions.js';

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
