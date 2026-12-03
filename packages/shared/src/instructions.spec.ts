import { describe, expect, it } from 'vitest';
import {
  CreateAgentInstructionRequestSchema,
  TokenBudgetStatusSchema,
  UpsertTokenBudgetRequestSchema,
  budgetEventAction,
  tokenBudgetLevel,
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
