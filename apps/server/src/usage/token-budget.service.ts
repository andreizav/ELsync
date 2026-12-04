import { Injectable } from '@nestjs/common';
import {
  budgetEventAction,
  tokenBudgetLevel,
  type TokenBudget,
  type TokenBudgetListResponse,
  type TokenBudgetScope,
  type TokenBudgetStatus,
  type UpsertTokenBudgetRequest,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma, TokenBudget as TokenBudgetRow } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import type { LlmUsage } from './adapters/llm-adapter.js';

/** К каким окнам бюджета относится вызов модели; `daily` действует всегда. */
export interface BudgetScopeRef {
  /** Задача: `agentJobId`, `workflowRunId` или `agentInstructionId`. */
  jobId?: string | undefined;
  /** Сессия чата: `threadId`. */
  sessionId?: string | undefined;
}

interface UsageTotals {
  tokens: number;
  /** Сумма известных цен; вызовы без цены не добавляют $. */
  costUsd: number;
  unknownCostCalls: number;
}

/** Бюджет, применимый к вызову, с расходом в окне до этого вызова. */
export interface BudgetWindow {
  row: TokenBudgetRow;
  used: UsageTotals;
  windowStart: Date | null;
}

/** Состояние бюджетов на время одного вызова; без бюджетов — `null`, шлюз ничего не проверяет. */
export interface BudgetCheck {
  tenantId: string;
  windows: BudgetWindow[];
}

export type BudgetDecision =
  | { kind: 'allow' }
  /** 100 % у бюджета с `switch_to_local`: вызов идёт только на локальную модель. */
  | { kind: 'local_only'; budgetIds: string[] };

/**
 * Бюджеты токенов (V3-17, spec §13): окна `job | session | daily`.
 * - до вызова: прогноз (`count_tokens`/эвристика) + расход окна → 100 % ⇒ `pause` (ошибка
 *   `TOKEN_BUDGET_EXCEEDED`, 429) или `switch_to_local` (шлюз берёт только Ollama/LM Studio);
 * - после вызова: факт; пересечение `warnRatio` → `budget.warning`, 100 % → `budget.exceeded`.
 * Пересечение считается по расходу до и после вызова — без состояния в памяти процесса.
 * Токены окна = вход + выход + кэш (как индикатор строки статуса); лимит $ — по известным ценам.
 */
@Injectable()
export class TokenBudgetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly audit: AuditService,
  ) {}

  // ── REST ──────────────────────────────────────────────────────────────

  async list(tenantId: string, now = new Date()): Promise<TokenBudgetListResponse> {
    const rows = await this.prisma.tokenBudget.findMany({
      where: { tenantId },
      orderBy: [{ scope: 'asc' }, { createdAt: 'asc' }],
    });
    return Promise.all(
      rows.map(async (row) => {
        const windowStart = row.scope === 'daily' ? utcDayStart(now) : null;
        const used = await this.usedInWindow(tenantId, row.scope, row.scopeId, windowStart);
        return toStatus(row, used, windowStart);
      }),
    );
  }

  async upsert(
    tenantId: string,
    body: UpsertTokenBudgetRequest,
    actor: AuditActor,
  ): Promise<TokenBudgetStatus> {
    const data = {
      maxTokens: body.maxTokens,
      maxCostUsd: body.maxCostUsd,
      warnRatio: body.warnRatio,
      onLimitAction: body.onLimitAction,
    };
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.tokenBudget.findFirst({
        where: { tenantId, scope: body.scope, scopeId: body.scopeId },
      });
      const saved = existing
        ? await tx.tokenBudget.update({ where: { id: existing.id, tenantId }, data })
        : await tx.tokenBudget.create({
            data: { tenantId, scope: body.scope, scopeId: body.scopeId, ...data },
          });
      await this.audit.record(
        {
          tenantId,
          actor,
          action: 'token_budget.put',
          target: `token_budget:${saved.id}`,
          details: { ...body },
        },
        tx,
      );
      return saved;
    });
    const windowStart = row.scope === 'daily' ? utcDayStart(new Date()) : null;
    return toStatus(
      row,
      await this.usedInWindow(tenantId, row.scope, row.scopeId, windowStart),
      windowStart,
    );
  }

  async remove(tenantId: string, id: string, actor: AuditActor): Promise<void> {
    const deleted = await this.prisma.tokenBudget.deleteMany({ where: { id, tenantId } });
    if (deleted.count === 0) {
      throw new ElsyncError('TOKEN_BUDGET_NOT_FOUND', 'Бюджет не найден', { id }, { status: 404 });
    }
    await this.audit.record({
      tenantId,
      actor,
      action: 'token_budget.delete',
      target: `token_budget:${id}`,
    });
  }

  // ── Проверки вокруг вызова модели ───────────────────────────────────

  /** Применимые бюджеты (daily + job/session по ссылкам) и расход их окон до вызова. */
  async prepare(
    tenantId: string,
    ref: BudgetScopeRef = {},
    now = new Date(),
  ): Promise<BudgetCheck | null> {
    const or: Prisma.TokenBudgetWhereInput[] = [{ scope: 'daily', scopeId: null }];
    if (ref.jobId) or.push({ scope: 'job', scopeId: ref.jobId });
    if (ref.sessionId) or.push({ scope: 'session', scopeId: ref.sessionId });
    const rows = await this.prisma.tokenBudget.findMany({ where: { tenantId, OR: or } });
    if (rows.length === 0) return null;

    const windows = await Promise.all(
      rows.map(async (row) => {
        const windowStart = row.scope === 'daily' ? utcDayStart(now) : null;
        return {
          row,
          windowStart,
          used: await this.usedInWindow(tenantId, row.scope, row.scopeId, windowStart),
        };
      }),
    );
    return { tenantId, windows };
  }

  /**
   * Решение до вызова по прогнозу входных токенов. `pause` важнее `switch_to_local`:
   * если хоть один исчерпанный бюджет требует паузы — вызова нет.
   */
  decide(check: BudgetCheck, estimatedTokens: number): BudgetDecision {
    const exhausted = check.windows.filter(
      (w) => ratioOf(w.row, w.used.tokens + estimatedTokens, w.used.costUsd) >= 1,
    );
    if (exhausted.length === 0) return { kind: 'allow' };

    const pause = exhausted.find((w) => w.row.onLimitAction === 'pause');
    if (pause) {
      const ratio = ratioOf(pause.row, pause.used.tokens + estimatedTokens, pause.used.costUsd);
      this.publish(check.tenantId, 'budget.exceeded', pause.row, ratio);
      throw new ElsyncError(
        'TOKEN_BUDGET_EXCEEDED',
        `Бюджет токенов (${pause.row.scope}) исчерпан: вызов модели приостановлен`,
        {
          budgetId: pause.row.id,
          scope: pause.row.scope,
          ...(pause.row.scopeId && { scopeId: pause.row.scopeId }),
          ratio: round(ratio),
          estimatedTokens,
        },
        { status: 429 },
      );
    }
    return { kind: 'local_only', budgetIds: exhausted.map((w) => w.row.id) };
  }

  /** После вызова: пересечения порогов → `budget.warning` / `budget.exceeded`. */
  afterCall(check: BudgetCheck, usage: LlmUsage, costUsd: number | null): void {
    const callTokens = totalTokens(usage);
    for (const w of check.windows) {
      const before = ratioOf(w.row, w.used.tokens, w.used.costUsd);
      const after = ratioOf(w.row, w.used.tokens + callTokens, w.used.costUsd + (costUsd ?? 0));
      if (before < 1 && after >= 1) {
        this.publish(check.tenantId, 'budget.exceeded', w.row, after);
      } else if (before < w.row.warnRatio && after >= w.row.warnRatio && after < 1) {
        this.publish(check.tenantId, 'budget.warning', w.row, after);
      }
    }
  }

  /**
   * Нужно ли вызывать точный `count_tokens` у провайдера: делаем это только в пограничной зоне
   * (≥ threshold от maxTokens с учётом запаса ×1.5 к эвристике), чтобы не удваивать RPM.
   */
  isNearTokenLimit(check: BudgetCheck, heuristicTokens: number, threshold = 0.85): boolean {
    const conservative = Math.ceil(heuristicTokens * 1.5);
    return check.windows.some(
      (w) =>
        w.row.maxTokens !== null && (w.used.tokens + conservative) / w.row.maxTokens >= threshold,
    );
  }

  /** Минимальный остаток бюджета в $ среди окон с заданным `maxCostUsd`, либо `null`. */
  remainingCostUsd(check: BudgetCheck): number | null {
    let minRemaining: number | null = null;
    for (const w of check.windows) {
      if (w.row.maxCostUsd === null) continue;
      const limit = Number(w.row.maxCostUsd);
      if (!Number.isFinite(limit) || limit <= 0) continue;
      const remaining = Math.max(0, limit - w.used.costUsd);
      minRemaining = minRemaining === null ? remaining : Math.min(minRemaining, remaining);
    }
    return minRemaining;
  }

  /** Событие при переключении на локальную модель (100 % у `switch_to_local`). */
  notifyLocalSwitch(
    check: BudgetCheck,
    budgetIds: readonly string[],
    estimatedTokens: number,
  ): void {
    for (const w of check.windows) {
      if (!budgetIds.includes(w.row.id)) continue;
      this.publish(
        check.tenantId,
        'budget.exceeded',
        w.row,
        ratioOf(w.row, w.used.tokens + estimatedTokens, w.used.costUsd),
      );
    }
  }

  private publish(
    tenantId: string,
    type: 'budget.warning' | 'budget.exceeded',
    row: TokenBudgetRow,
    ratio: number,
  ): void {
    const level = tokenBudgetLevel(ratio, row.warnRatio);
    this.realtime.publish(tenantId, type, {
      scope: row.scope,
      ...(row.scopeId && { scopeId: row.scopeId }),
      ratio: round(ratio),
      action: budgetEventAction(level, row.onLimitAction),
    });
  }

  private async usedInWindow(
    tenantId: string,
    scope: TokenBudgetScope,
    scopeId: string | null,
    windowStart: Date | null,
  ): Promise<UsageTotals> {
    const where: Prisma.TokenUsageWhereInput = { tenantId };
    if (scope === 'daily' && windowStart) {
      where.at = { gte: windowStart };
    } else if (scope === 'job' && scopeId) {
      where.OR = [
        { agentJobId: scopeId },
        { workflowRunId: scopeId },
        { agentInstructionId: scopeId },
      ];
    } else if (scope === 'session' && scopeId) {
      where.chatMessages = { some: { threadId: scopeId, tenantId } };
    } else {
      return { tokens: 0, costUsd: 0, unknownCostCalls: 0 };
    }

    const [agg, unknownCostCalls] = await Promise.all([
      this.prisma.tokenUsage.aggregate({
        where,
        _sum: {
          inputTokens: true,
          outputTokens: true,
          cacheReadTokens: true,
          cacheWriteTokens: true,
          costUsd: true,
        },
      }),
      this.prisma.tokenUsage.count({ where: { ...where, costUsd: null } }),
    ]);
    return {
      tokens:
        (agg._sum.inputTokens ?? 0) +
        (agg._sum.outputTokens ?? 0) +
        (agg._sum.cacheReadTokens ?? 0) +
        (agg._sum.cacheWriteTokens ?? 0),
      costUsd: agg._sum.costUsd === null ? 0 : Number(agg._sum.costUsd),
      unknownCostCalls,
    };
  }
}

export function totalTokens(usage: LlmUsage): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Доля расхода: максимум по заданным лимитам (токены и/или $). */
export function ratioOf(
  row: Pick<TokenBudgetRow, 'maxTokens' | 'maxCostUsd'>,
  tokens: number,
  costUsd: number,
): number {
  const byTokens = row.maxTokens ? tokens / row.maxTokens : 0;
  const maxCost = row.maxCostUsd === null ? 0 : Number(row.maxCostUsd);
  const byCost = maxCost > 0 ? costUsd / maxCost : 0;
  return Math.max(byTokens, byCost);
}

function round(ratio: number): number {
  return Math.round(ratio * 10_000) / 10_000;
}

function toBudget(row: TokenBudgetRow): TokenBudget {
  return {
    id: row.id,
    tenantId: row.tenantId,
    scope: row.scope,
    scopeId: row.scopeId,
    maxTokens: row.maxTokens,
    maxCostUsd: row.maxCostUsd === null ? null : row.maxCostUsd.toString(),
    warnRatio: row.warnRatio,
    onLimitAction: row.onLimitAction,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStatus(
  row: TokenBudgetRow,
  used: UsageTotals,
  windowStart: Date | null,
): TokenBudgetStatus {
  const ratio = ratioOf(row, used.tokens, used.costUsd);
  return {
    budget: toBudget(row),
    usedTokens: used.tokens,
    usedCostUsd:
      used.unknownCostCalls > 0 && used.costUsd === 0 ? null : Math.round(used.costUsd * 1e6) / 1e6,
    ratio: round(ratio),
    level: tokenBudgetLevel(ratio, row.warnRatio),
    windowStart: windowStart?.toISOString() ?? null,
  };
}
