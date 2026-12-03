import { z } from 'zod';
import { ChatScopeTypeSchema } from './chat.js';
import { ChatScopeTypeV3Schema } from './console.js';
import { IdSchema, IsoDateTimeSchema, TenantIdSchema } from './common.js';

// ── Инструкции агенту (`agent_instructions`, V2 U02 → U06) ─────────────

export const AgentInstructionStatusSchema = z.enum([
  'QUEUED',
  'RUNNING',
  'DEMO_READY',
  'PUBLISHED',
  'FAILED',
]);
export type AgentInstructionStatus = z.infer<typeof AgentInstructionStatusSchema>;

/** Текст инструкции — тот же предел, что у `AgentPrompt.text`. */
const InstructionTextSchema = z.string().trim().min(1).max(20_000);

/**
 * Инструкция, проброшенная одной кнопкой из Чата / промпт-окна элемента в изолированный worktree.
 * Тяжёлые логи — только ссылкой `logFileUri` (`file://` в `ELSYNC_LOGS_DIR`), не в БД.
 */
export const AgentInstructionSchema = z.strictObject({
  id: IdSchema,
  tenantId: TenantIdSchema,
  chatSessionId: IdSchema.nullable(),
  sourceMessageId: IdSchema.nullable(),
  scopeType: ChatScopeTypeSchema,
  scopeId: z.string().min(1).max(200).nullable(),
  promptText: InstructionTextSchema,
  /** `claude_cli` | `gemini_cli` | `ollama` … */
  targetOrchestrator: z.string().min(1).max(100),
  status: AgentInstructionStatusSchema,
  gitBranch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  previewUrl: z.string().nullable(),
  subagentRuns: z.array(z.record(z.string(), z.unknown())).nullable(),
  logFileUri: z.string().startsWith('file://').nullable(),
  testSummary: z.record(z.string(), z.unknown()).nullable(),
  resultSummary: z.string().nullable(),
  agentJobId: IdSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  finishedAt: IsoDateTimeSchema.nullable(),
});
export type AgentInstruction = z.infer<typeof AgentInstructionSchema>;

/** `POST /agent-instructions` (U06): проброс из Чата или промпт-окна элемента. */
export const CreateAgentInstructionRequestSchema = z
  .strictObject({
    scopeType: ChatScopeTypeSchema,
    scopeId: z.string().min(1).max(200).optional(),
    promptText: InstructionTextSchema,
    targetOrchestrator: z.string().min(1).max(100),
    chatSessionId: IdSchema.optional(),
    sourceMessageId: IdSchema.optional(),
  })
  .refine((r) => r.scopeType === 'PROJECT' || r.scopeId !== undefined, {
    message: 'scopeId обязателен для ROUTINE и ELEMENT',
    path: ['scopeId'],
  });
export type CreateAgentInstructionRequest = z.infer<typeof CreateAgentInstructionRequestSchema>;

// ── Бюджеты токенов (`token_budgets`, V2 U02 → U04) ────────────────────

export const TokenBudgetScopeSchema = z.enum(['job', 'session', 'daily']);
export type TokenBudgetScope = z.infer<typeof TokenBudgetScopeSchema>;

/** 100% бюджета: мягкая пауза (`TOKEN_BUDGET_EXCEEDED`) или переключение на локальную модель. */
export const BudgetLimitActionSchema = z.enum(['pause', 'switch_to_local']);
export type BudgetLimitAction = z.infer<typeof BudgetLimitActionSchema>;

const BudgetLimitsSchema = z.strictObject({
  maxTokens: z.int().positive().nullable(),
  /** Строкой — Decimal без потери точности. */
  maxCostUsd: z
    .string()
    .regex(/^\d+(\.\d+)?$/, 'maxCostUsd — неотрицательное десятичное число')
    .nullable(),
  warnRatio: z.number().gt(0).lt(1),
  onLimitAction: BudgetLimitActionSchema,
});

function refineBudget(
  budget: {
    scope?: TokenBudgetScope;
    scopeId?: string | null;
    maxTokens?: number | null;
    maxCostUsd?: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (budget.scope === 'daily' && budget.scopeId) {
    ctx.addIssue({ code: 'custom', message: 'daily-бюджет без scopeId', path: ['scopeId'] });
  }
  if ((budget.scope === 'job' || budget.scope === 'session') && !budget.scopeId) {
    ctx.addIssue({ code: 'custom', message: 'нужен scopeId задачи/сессии', path: ['scopeId'] });
  }
  if (budget.maxTokens == null && budget.maxCostUsd == null) {
    ctx.addIssue({
      code: 'custom',
      message: 'задайте maxTokens и/или maxCostUsd',
      path: ['maxTokens'],
    });
  }
}

export const TokenBudgetSchema = z
  .strictObject({
    id: IdSchema,
    tenantId: TenantIdSchema,
    scope: TokenBudgetScopeSchema,
    scopeId: z.string().min(1).max(200).nullable(),
    ...BudgetLimitsSchema.shape,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .superRefine(refineBudget);
export type TokenBudget = z.infer<typeof TokenBudgetSchema>;

/** `PUT /token-budgets` (U04): upsert по `(scope, scopeId)`. */
export const UpsertTokenBudgetRequestSchema = z
  .strictObject({
    scope: TokenBudgetScopeSchema,
    scopeId: z.string().min(1).max(200).nullable().default(null),
    maxTokens: BudgetLimitsSchema.shape.maxTokens.default(null),
    maxCostUsd: BudgetLimitsSchema.shape.maxCostUsd.default(null),
    warnRatio: BudgetLimitsSchema.shape.warnRatio.default(0.8),
    onLimitAction: BudgetLimitActionSchema.default('pause'),
  })
  .superRefine(refineBudget);
export type UpsertTokenBudgetRequest = z.infer<typeof UpsertTokenBudgetRequestSchema>;

/** Уровень расхода бюджета: `< warnRatio` → ok, `≥ warnRatio` → warning, `≥ 1` → exceeded. */
export const TokenBudgetLevelSchema = z.enum(['ok', 'warning', 'exceeded']);
export type TokenBudgetLevel = z.infer<typeof TokenBudgetLevelSchema>;

/**
 * `GET /token-budgets` (V3-17): бюджет + факт расхода в его окне.
 * `ratio` — максимум из долей по токенам и по $ (по заданным лимитам).
 */
export const TokenBudgetStatusSchema = z.strictObject({
  budget: TokenBudgetSchema,
  usedTokens: z.int().nonnegative(),
  /** Сумма известных цен окна; null — в окне есть вызовы, и ни у одного цена не известна. */
  usedCostUsd: z.number().nonnegative().nullable(),
  ratio: z.number().nonnegative(),
  level: TokenBudgetLevelSchema,
  /** Начало окна для `daily` (UTC-полночь); для `job`/`session` — null. */
  windowStart: IsoDateTimeSchema.nullable(),
});
export type TokenBudgetStatus = z.infer<typeof TokenBudgetStatusSchema>;

export const TokenBudgetListResponseSchema = z.array(TokenBudgetStatusSchema);
export type TokenBudgetListResponse = z.infer<typeof TokenBudgetListResponseSchema>;

/** Действие в `budget.warning`/`budget.exceeded` по `onLimitAction`. */
export function budgetEventAction(
  level: TokenBudgetLevel,
  onLimitAction: BudgetLimitAction,
): 'warn' | 'pause' | 'local_model' {
  if (level !== 'exceeded') return 'warn';
  return onLimitAction === 'pause' ? 'pause' : 'local_model';
}

/** Уровень по доле расхода и порогу предупреждения. */
export function tokenBudgetLevel(ratio: number, warnRatio: number): TokenBudgetLevel {
  if (ratio >= 1) return 'exceeded';
  return ratio >= warnRatio ? 'warning' : 'ok';
}

/** Уровень делегирования в `TokenUsage.tier` (U06): 1 — локальная, 2 — быстрая облачная, 3 — флагман/CLI. */
export const DelegationTierSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type DelegationTier = z.infer<typeof DelegationTierSchema>;

// ── V3: инструкция с контекстом пульта V3 (`PROJECT | WORKFLOW | NODE`) ──

/** `POST /agent-instructions` V3 (V3-19): scope пульта и namespace. */
export const CreateAgentInstructionRequestV3Schema = z
  .strictObject({
    scopeType: ChatScopeTypeV3Schema,
    scopeId: z.string().min(1).max(200).optional(),
    namespace: z.string().min(1).max(200).default('default'),
    promptText: InstructionTextSchema,
    targetOrchestrator: z.string().min(1).max(100),
    chatSessionId: IdSchema.optional(),
    sourceMessageId: IdSchema.optional(),
  })
  .refine((r) => r.scopeType === 'PROJECT' || r.scopeId !== undefined, {
    message: 'scopeId обязателен для WORKFLOW и NODE',
    path: ['scopeId'],
  });
export type CreateAgentInstructionRequestV3 = z.infer<typeof CreateAgentInstructionRequestV3Schema>;
