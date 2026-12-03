import { describe, expect, it } from 'vitest';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { Prisma, type TokenBudget as TokenBudgetRow } from '../generated/prisma/client.js';
import type { RealtimeService } from '../realtime/realtime.service.js';
import {
  ratioOf,
  TokenBudgetService,
  utcDayStart,
  type BudgetCheck,
} from './token-budget.service.js';

type Published = { type: string; data: unknown };

function makeService(): { service: TokenBudgetService; events: Published[] } {
  const events: Published[] = [];
  const realtime = {
    publish: (_tenant: string, type: string, data: unknown) => {
      events.push({ type, data });
    },
  } as unknown as RealtimeService;
  const service = new TokenBudgetService({} as PrismaService, realtime, {} as AuditService);
  return { service, events };
}

function row(over: Partial<TokenBudgetRow> = {}): TokenBudgetRow {
  return {
    id: 'b-daily',
    tenantId: 'owner',
    scope: 'daily',
    scopeId: null,
    maxTokens: 1000,
    maxCostUsd: null,
    warnRatio: 0.8,
    onLimitAction: 'pause',
    createdAt: new Date('2026-12-03T00:00:00Z'),
    updatedAt: new Date('2026-12-03T00:00:00Z'),
    ...over,
  };
}

function check(
  windows: Array<{ row: TokenBudgetRow; tokens: number; costUsd?: number }>,
): BudgetCheck {
  return {
    tenantId: 'owner',
    windows: windows.map((w) => ({
      row: w.row,
      windowStart: null,
      used: { tokens: w.tokens, costUsd: w.costUsd ?? 0, unknownCostCalls: 0 },
    })),
  };
}

const usage = (input: number, output = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

describe('TokenBudgetService — прогноз до вызова (V3-17)', () => {
  it('ниже 100 % с учётом прогноза — allow, без событий', () => {
    const { service, events } = makeService();
    expect(service.decide(check([{ row: row(), tokens: 500 }]), 400)).toEqual({ kind: 'allow' });
    expect(events).toEqual([]);
  });

  it('100 % и pause → TOKEN_BUDGET_EXCEEDED (429) + budget.exceeded{action: pause}', () => {
    const { service, events } = makeService();
    expect(() => service.decide(check([{ row: row(), tokens: 900 }]), 150)).toThrowError(
      expect.objectContaining({ code: 'TOKEN_BUDGET_EXCEEDED', status: 429 }),
    );
    expect(events).toEqual([
      { type: 'budget.exceeded', data: { scope: 'daily', ratio: 1.05, action: 'pause' } },
    ]);
  });

  it('100 % и switch_to_local → local_only (событие — после фактического переключения)', () => {
    const { service, events } = makeService();
    const c = check([
      {
        row: row({ id: 'b-job', scope: 'job', scopeId: 'run-1', onLimitAction: 'switch_to_local' }),
        tokens: 1000,
      },
    ]);
    expect(service.decide(c, 1)).toEqual({ kind: 'local_only', budgetIds: ['b-job'] });
    expect(events).toEqual([]);

    service.notifyLocalSwitch(c, ['b-job'], 1);
    expect(events).toEqual([
      {
        type: 'budget.exceeded',
        data: { scope: 'job', scopeId: 'run-1', ratio: 1.001, action: 'local_model' },
      },
    ]);
  });

  it('pause важнее switch_to_local, если исчерпаны оба', () => {
    const { service } = makeService();
    const c = check([
      {
        row: row({ id: 'local', scope: 'job', scopeId: 'j', onLimitAction: 'switch_to_local' }),
        tokens: 2000,
      },
      { row: row({ id: 'pause' }), tokens: 2000 },
    ]);
    expect(() => service.decide(c, 0)).toThrowError(
      expect.objectContaining({ code: 'TOKEN_BUDGET_EXCEEDED' }),
    );
  });

  it('лимит $: доля по стоимости, когда она больше доли по токенам', () => {
    const r = row({ maxTokens: 1_000_000, maxCostUsd: new Prisma.Decimal('2.00') });
    expect(ratioOf(r, 10, 1.5)).toBeCloseTo(0.75);
    expect(ratioOf(row({ maxTokens: null, maxCostUsd: null }), 10, 10)).toBe(0);
  });
});

describe('TokenBudgetService — факт после вызова: пересечения порогов', () => {
  it('пересечение 80 % → ровно одно budget.warning', () => {
    const { service, events } = makeService();
    service.afterCall(check([{ row: row(), tokens: 700 }]), usage(100, 50), 0);
    expect(events).toEqual([
      { type: 'budget.warning', data: { scope: 'daily', ratio: 0.85, action: 'warn' } },
    ]);
  });

  it('уже выше 80 % — повторного warning нет; пересечение 100 % → budget.exceeded', () => {
    const { service, events } = makeService();
    service.afterCall(check([{ row: row(), tokens: 850 }]), usage(50), 0);
    expect(events).toEqual([]);

    service.afterCall(
      check([{ row: row({ onLimitAction: 'switch_to_local' }), tokens: 900 }]),
      usage(100, 20),
      0,
    );
    expect(events).toEqual([
      { type: 'budget.exceeded', data: { scope: 'daily', ratio: 1.02, action: 'local_model' } },
    ]);
  });

  it('прыжок через оба порога за один вызов — только budget.exceeded', () => {
    const { service, events } = makeService();
    service.afterCall(check([{ row: row(), tokens: 100 }]), usage(5000), null);
    expect(events.map((e) => e.type)).toEqual(['budget.exceeded']);
  });

  it('utcDayStart — UTC-полночь', () => {
    expect(utcDayStart(new Date('2026-12-03T23:59:00+02:00')).toISOString()).toBe(
      '2026-12-03T00:00:00.000Z',
    );
  });
});
