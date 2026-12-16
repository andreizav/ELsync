import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ModelRefSchema,
  type AiProvider,
  type JsonSchema,
  type ModelRef,
  type ProviderCheckResponse,
  type ProviderModelInfo,
  type ProviderType,
} from '@elsync/shared';
import { z } from 'zod';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_TENANT_ID } from '../database/seed-database.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { SECRET_META_SELECT, SecretsService, toSecretMeta } from '../secrets/secrets.service.js';
import { LmStudioProviderService } from '../providers/lm-studio-provider.service.js';
import type {
  LlmCompleteRequest,
  LlmCompleteResult,
  LlmGateway,
  LlmMessage,
} from '../nodes/node-handler.js';

import {
  AnthropicAdapter,
  ANTHROPIC_BASE,
  ANTHROPIC_VERSION,
} from './adapters/anthropic.adapter.js';
import { GEMINI_BASE, GeminiInteractionsAdapter } from './adapters/gemini-interactions.adapter.js';
import {
  estimateInputTokens,
  FallbackableLlmError,
  llmFetch,
  requireProviderBaseUrl,
  trimBase,
  type AdapterCompleteResult,
} from './adapters/llm-adapter.js';
import type { LlmDeltaSink } from './adapters/llm-stream.js';
import { OllamaAdapter } from './adapters/ollama.adapter.js';
import { OpenAiCompatAdapter } from './adapters/openai-compat.adapter.js';
import { LLM_HTTP_FETCH, type HttpFetchLike } from './llm-http.js';
import { TokenBudgetService, type BudgetCheck } from './token-budget.service.js';

export { LLM_HTTP_FETCH, type HttpFetchLike };
export type { LlmDeltaSink };

const LOCAL_PROVIDER_TYPES = ['OLLAMA', 'LM_STUDIO'] as const satisfies readonly ProviderType[];

/**
 * Единый шлюз ИИ-провайдеров (§11.1, T08a → V3-17, spec §13):
 * - маршрутизация `primary -> fallbacks` при 429 / 5xx / timeout / refusal;
 * - адаптеры `usage/adapters/*`: Anthropic (`cache_control` + `count_tokens`), Gemini — только
 *   Interactions API, Ollama (`/api/chat`, `/api/embed`), OpenAI-compat, LM Studio;
 * - бюджеты `TokenBudgetService`: прогноз до вызова, факт после, 80 % / 100 % (pause | local);
 * - список моделей из API провайдера (`GET /providers/:id/models`) и проверка (`POST /providers/:id/check`);
 * - запись `TokenUsage` + расчёт `costUsd` по `ModelPrice` (`computed` или `unknown`, Ollama = `0`).
 */
@Injectable()
export class LlmGatewayService implements LlmGateway {
  private readonly logger = new Logger(LlmGatewayService.name);
  private readonly fetchImpl: HttpFetchLike;
  private readonly lmStudioProvider: LmStudioProviderService;
  private readonly anthropic: AnthropicAdapter;
  private readonly gemini: GeminiInteractionsAdapter;
  private readonly ollama: OllamaAdapter;
  private readonly openAiCompat: OpenAiCompatAdapter;
  private readonly providerCooldownUntil = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    @Optional() @Inject(LLM_HTTP_FETCH) fetchImpl?: HttpFetchLike | null,
    @Optional() @Inject(LmStudioProviderService) lmStudioProvider?: LmStudioProviderService | null,
    @Optional() @Inject(TokenBudgetService) private readonly budgets?: TokenBudgetService | null,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
    this.lmStudioProvider = lmStudioProvider ?? new LmStudioProviderService(this.fetchImpl);
    this.anthropic = new AnthropicAdapter(this.fetchImpl);
    this.gemini = new GeminiInteractionsAdapter(this.fetchImpl);
    this.ollama = new OllamaAdapter(this.fetchImpl);
    this.openAiCompat = new OpenAiCompatAdapter(this.fetchImpl);
  }

  private fetchUpstream(url: string, init: RequestInit = {}): Promise<Response> {
    return llmFetch(this.fetchImpl, url, init);
  }

  async listProviderModels(tenantId: string, providerId: string): Promise<ProviderModelInfo[]> {
    const provider = await this.prisma.aiProvider.findFirst({
      where: { id: providerId, tenantId },
    });
    if (!provider) {
      throw new ElsyncError(
        'PROVIDER_NOT_FOUND',
        'Провайдер не найден',
        { providerId },
        { status: 404 },
      );
    }

    const apiKey = provider.secretId
      ? (await this.secrets.reveal(tenantId, provider.secretId)).reveal()
      : null;

    if (provider.type === 'ANTHROPIC') {
      const base = trimBase(provider.baseUrl, ANTHROPIC_BASE);
      const res = await this.fetchUpstream(`${base}/v1/models`, {
        headers: {
          'x-api-key': apiKey ?? '',
          'anthropic-version': ANTHROPIC_VERSION,
        },
      });
      await assertUpstreamOk(res, provider.type);
      const body = (await res.json()) as {
        data?: Array<{ id?: string; display_name?: string }>;
      };
      return (body.data ?? [])
        .filter((m): m is { id: string; display_name?: string } => typeof m.id === 'string')
        .map((m) => ({
          id: m.id,
          ...(m.display_name !== undefined && { displayName: m.display_name }),
        }));
    }

    if (provider.type === 'OLLAMA') {
      const base = requireProviderBaseUrl(provider.baseUrl, 'OLLAMA');
      const res = await this.fetchUpstream(`${base}/api/tags`);
      await assertUpstreamOk(res, provider.type);
      const body = (await res.json()) as {
        models?: Array<{ name?: string; model?: string }>;
      };
      return (body.models ?? [])
        .map((m) => m.name ?? m.model)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
        .map((id) => ({ id, displayName: id }));
    }

    if (provider.type === 'LM_STUDIO') {
      return this.lmStudioProvider.listModels(provider.baseUrl, apiKey);
    }

    if (provider.type === 'OPENAI_COMPAT') {
      const base = requireProviderBaseUrl(provider.baseUrl, 'OPENAI_COMPAT');
      const res = await this.fetchUpstream(`${base}/v1/models`, {
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      });
      await assertUpstreamOk(res, provider.type);
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      return (body.data ?? [])
        .filter((m): m is { id: string } => typeof m.id === 'string')
        .map((m) => ({ id: m.id }));
    }

    // GEMINI: список моделей (`models.list`); генерация — только Interactions API (адаптер).
    // Ключ — заголовком `x-goog-api-key`, не в query (не попадает в логи URL).
    const res = await this.fetchUpstream(
      `${trimBase(provider.baseUrl, GEMINI_BASE)}/v1beta/models`,
      {
        headers: apiKey ? { 'x-goog-api-key': apiKey } : {},
      },
    );
    await assertUpstreamOk(res, provider.type);
    const body = (await res.json()) as {
      models?: Array<{ name?: string; displayName?: string; inputTokenLimit?: number }>;
    };
    return (body.models ?? [])
      .filter(
        (m): m is { name: string; displayName?: string; inputTokenLimit?: number } =>
          typeof m.name === 'string',
      )
      .map((m) => ({
        id: m.name.replace(/^models\//, ''),
        ...(m.displayName !== undefined && { displayName: m.displayName }),
        ...(Number.isInteger(m.inputTokenLimit) &&
          (m.inputTokenLimit ?? 0) > 0 && { contextWindow: m.inputTokenLimit }),
      }));
  }

  async checkProvider(
    tenantId: string,
    providerId: string,
    actor: AuditActor,
  ): Promise<ProviderCheckResponse> {
    let ok: boolean;
    let message: string | undefined;
    try {
      const models = await this.listProviderModels(tenantId, providerId);
      ok = true;
      message = `Доступно моделей: ${models.length}`;
    } catch (error) {
      ok = false;
      message = error instanceof Error ? error.message : String(error);
    }

    const checkedAt = new Date();
    const updated = await this.prisma.aiProvider.update({
      where: { id: providerId, tenantId },
      data: { lastCheckAt: checkedAt, lastCheckOk: ok },
      include: { secret: { select: SECRET_META_SELECT } },
    });

    await this.audit.record({
      tenantId,
      actor,
      action: 'provider.check',
      target: `provider:${providerId}`,
      details: { ok, message },
    });

    const providerView: AiProvider = {
      id: updated.id,
      type: updated.type,
      name: updated.name,
      baseUrl: updated.baseUrl,
      enabled: updated.enabled,
      apiKey: updated.secret ? toSecretMeta(updated.secret) : null,
      lastCheckAt: updated.lastCheckAt?.toISOString() ?? null,
      lastCheckOk: updated.lastCheckOk,
    };

    return {
      ok,
      checkedAt: checkedAt.toISOString(),
      ...(message !== undefined && { message }),
      provider: providerView,
    };
  }

  async complete(request: LlmCompleteRequest): Promise<LlmCompleteResult> {
    const tenantId = request.tenantId ?? LOCAL_TENANT_ID;
    const explicitCandidates: ModelRef[] = [
      ...(request.primaryModel ? [request.primaryModel] : []),
      ...(request.fallbackModels ?? []),
    ];

    const profile = await this.prisma.modelProfile.findUnique({
      where: { tenantId_purpose: { tenantId, purpose: request.purpose } },
    });

    const primaryParsed = ModelRefSchema.nullable().safeParse(profile?.primary ?? null);
    const fallbacksParsed = z
      .array(ModelRefSchema)
      .catch([])
      .parse(profile?.fallbacks ?? []);
    const profileCandidates: ModelRef[] = [
      ...(primaryParsed.success && primaryParsed.data ? [primaryParsed.data] : []),
      ...fallbacksParsed,
    ];

    const seen = new Set<string>();
    const candidates: ModelRef[] = [];
    for (const ref of [...explicitCandidates, ...profileCandidates]) {
      const key = `${ref.providerId}::${ref.modelId}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(ref);
      }
    }

    if (candidates.length === 0) {
      throw new ElsyncError(
        'MODEL_PROFILE_EMPTY',
        `Модель для назначения ${request.purpose} не выбрана; настройте её в Настройках`,
        { purpose: request.purpose },
        { status: 400 },
      );
    }

    return this.executeCandidates(tenantId, candidates, request, 'api');
  }

  async completeWithModelRef(
    tenantId: string,
    ref: ModelRef,
    request: Omit<LlmCompleteRequest, 'purpose' | 'tenantId'> & {
      purpose?: LlmCompleteRequest['purpose'];
    },
    source = 'api',
  ): Promise<LlmCompleteResult> {
    return this.executeCandidates(tenantId, [ref], modelRefRequest(tenantId, request), source);
  }

  /**
   * V3-18: то же, что `completeWithModelRef`, но ответ печатается потоком — дельты уходят в
   * `onDelta` по мере прихода (Anthropic/OpenAI-compat/LM Studio — SSE, Ollama — NDJSON;
   * Gemini Interactions — одним куском после ответа). Запасной кандидат пробуется, только пока
   * не ушло ни одной дельты: начатый ответ другой моделью не продолжается.
   */
  async streamWithModelRef(
    tenantId: string,
    ref: ModelRef,
    request: Omit<LlmCompleteRequest, 'purpose' | 'tenantId'> & {
      purpose?: LlmCompleteRequest['purpose'];
    },
    onDelta: LlmDeltaSink,
    source = 'api',
  ): Promise<LlmCompleteResult> {
    return this.executeCandidates(
      tenantId,
      [ref],
      modelRefRequest(tenantId, request),
      source,
      onDelta,
    );
  }

  private async executeCandidates(
    tenantId: string,
    initialCandidates: readonly ModelRef[],
    request: LlmCompleteRequest,
    source: string,
    onDelta?: LlmDeltaSink,
  ): Promise<LlmCompleteResult> {
    let deltasSent = 0;
    const sink: LlmDeltaSink | undefined = onDelta
      ? (delta) => {
          deltasSent += 1;
          onDelta(delta);
        }
      : undefined;
    let lastFallbackErr: FallbackableLlmError | null = null;
    let candidates: readonly ModelRef[] = initialCandidates;

    // V3-17: бюджет — прогноз до вызова (pause → 429, switch_to_local → только локальные).
    const budgetCheck = this.budgets
      ? await this.budgets.prepare(tenantId, {
          jobId: request.budget?.jobId ?? request.runId,
          sessionId: request.budget?.sessionId,
        })
      : null;
    if (budgetCheck && this.budgets) {
      const heuristic = estimateInputTokens(request.messages);
      const estimated = this.budgets.isNearTokenLimit(budgetCheck, heuristic)
        ? await this.estimateTokens(tenantId, candidates[0], request.messages)
        : heuristic;
      const decision = this.budgets.decide(budgetCheck, estimated);
      if (decision.kind === 'local_only') {
        candidates = await this.localCandidates(tenantId, candidates);
        if (candidates.length === 0) {
          throw new ElsyncError(
            'TOKEN_BUDGET_EXCEEDED',
            'Бюджет токенов исчерпан, а локальная модель (Ollama/LM Studio) недоступна',
            { budgetIds: decision.budgetIds, reason: 'NO_LOCAL_MODEL' },
            { status: 429 },
          );
        }
        const switched =
          candidates.length !== initialCandidates.length ||
          candidates.some((c, i) => c !== initialCandidates[i]);
        // Уже локальные кандидаты — не дублировать событие на каждом вызове.
        if (switched) this.budgets.notifyLocalSwitch(budgetCheck, decision.budgetIds, estimated);
      }
    }

    const now = Date.now();
    // При наличии нескольких кандидатов временно пропускаем провайдеры на 429-cooldown.
    const activeCandidates =
      candidates.length > 1
        ? candidates.filter((ref) => {
            const until = this.providerCooldownUntil.get(`${tenantId}:${ref.providerId}`);
            return until === undefined || until <= now;
          })
        : candidates;
    const orderedCandidates = activeCandidates.length > 0 ? activeCandidates : candidates;
    if (orderedCandidates.length < candidates.length) {
      lastFallbackErr = new FallbackableLlmError(
        'LLM_RATE_LIMITED',
        'Часть провайдеров временно пропущена из-за cooldown после HTTP 429',
      );
    }

    for (const ref of orderedCandidates) {
      const provider = await this.prisma.aiProvider.findFirst({
        where: { id: ref.providerId, tenantId },
      });
      if (!provider || !provider.enabled) {
        lastFallbackErr = new FallbackableLlmError(
          'PROVIDER_UNAVAILABLE',
          `Провайдер ${ref.providerId} недоступен или выключен`,
        );
        continue;
      }

      const apiKey = provider.secretId
        ? (await this.secrets.reveal(tenantId, provider.secretId)).reveal()
        : null;

      try {
        const adapterParams = {
          providerType: provider.type,
          baseUrl: provider.baseUrl,
          apiKey,
          modelId: ref.modelId,
          messages: request.messages,
          schema: request.schema,
          maxOutputTokens: request.maxOutputTokens,
        };
        const raw = sink
          ? await this.invokeProviderAdapterStream(adapterParams, sink)
          : await this.invokeProviderAdapter(adapterParams);

        const cost = await this.computeCost(provider.type, ref.modelId, raw.usage);
        const usageRow = await this.prisma.tokenUsage.create({
          data: {
            tenantId,
            provider: provider.type,
            modelId: ref.modelId,
            source:
              (provider.type === 'OLLAMA' || provider.type === 'LM_STUDIO') && source === 'api'
                ? provider.type.toLowerCase()
                : source,
            workflowId: request.routineId ?? null,
            workflowRunId: request.runId ?? null,
            nodeKey: request.nodeId ?? null,
            agentJobId: request.attribution?.agentJobId ?? null,
            agentInstructionId: request.attribution?.agentInstructionId ?? null,
            tier: request.attribution?.tier ?? null,
            inputTokens: raw.usage.inputTokens,
            outputTokens: raw.usage.outputTokens,
            cacheReadTokens: raw.usage.cacheReadTokens,
            cacheWriteTokens: raw.usage.cacheWriteTokens,
            costUsd: cost.costUsd,
            costSource: cost.costSource,
          },
        });

        this.afterBudget(budgetCheck, raw.usage, cost.costUsd);
        this.realtime.publish(tenantId, 'usage.updated', {
          provider: provider.type,
          modelId: ref.modelId,
          inputTokens: raw.usage.inputTokens,
          outputTokens: raw.usage.outputTokens,
          costUsd: cost.costUsd,
        });

        const primaryRef = initialCandidates[0];
        const fallbackUsed =
          primaryRef !== undefined &&
          (ref.providerId !== primaryRef.providerId || ref.modelId !== primaryRef.modelId);

        return {
          provider: provider.type,
          modelId: ref.modelId,
          text: raw.text,
          ...(raw.data !== undefined && { data: raw.data }),
          ...(fallbackUsed && { fallbackUsed: true }),
          tokenUsageId: usageRow.id,
          costUsd: cost.costUsd,
          costSource: cost.costSource,
          usage: raw.usage,
        };
      } catch (error) {
        if (error instanceof FallbackableLlmError && deltasSent > 0) {
          throw new ElsyncError(
            error.code,
            `Поток ответа ${provider.type}/${ref.modelId} оборвался: ${error.message}`,
            error.details,
            { status: 502 },
          );
        }
        if (error instanceof FallbackableLlmError) {
          if (error.code === 'LLM_RATE_LIMITED') {
            const cooldownMs = Math.min(120_000, Math.max(1_000, error.retryAfterMs ?? 15_000));
            this.providerCooldownUntil.set(
              `${tenantId}:${ref.providerId}`,
              Date.now() + cooldownMs,
            );
          }
          this.logger.warn(
            `Fallback после ${provider.type}/${ref.modelId}: ${error.code} (${error.message})`,
          );
          lastFallbackErr = error;
          continue;
        }
        throw error;
      }
    }

    throw new ElsyncError(
      lastFallbackErr?.code || 'LLM_ALL_PROVIDERS_FAILED',
      lastFallbackErr?.message ?? 'Все кандидаты моделей в профиле завершились ошибкой',
      lastFallbackErr?.details,
      { status: 502 },
    );
  }

  private async invokeProviderAdapter(params: {
    providerType: ProviderType;
    baseUrl: string | null;
    apiKey: string | null;
    modelId: string;
    messages: readonly LlmMessage[];
    schema?: JsonSchema | undefined;
    maxOutputTokens?: number | undefined;
  }): Promise<AdapterCompleteResult> {
    switch (params.providerType) {
      case 'ANTHROPIC':
        return this.anthropic.complete(params);
      case 'GEMINI':
        return this.gemini.complete(params);
      case 'OLLAMA':
        return this.ollama.complete(params);
      case 'OPENAI_COMPAT':
        return this.openAiCompat.complete(params);
      case 'LM_STUDIO':
        return this.lmStudioProvider.complete({
          baseUrl: params.baseUrl,
          apiKey: params.apiKey,
          modelId: params.modelId,
          messages: params.messages,
          schema: params.schema,
          ...(params.maxOutputTokens !== undefined && { maxTokens: params.maxOutputTokens }),
        });
    }
  }

  private async invokeProviderAdapterStream(
    params: {
      providerType: ProviderType;
      baseUrl: string | null;
      apiKey: string | null;
      modelId: string;
      messages: readonly LlmMessage[];
      schema?: JsonSchema | undefined;
      maxOutputTokens?: number | undefined;
    },
    onDelta: LlmDeltaSink,
  ): Promise<AdapterCompleteResult> {
    switch (params.providerType) {
      case 'ANTHROPIC':
        return this.anthropic.completeStream(params, onDelta);
      case 'OLLAMA':
        return this.ollama.completeStream(params, onDelta);
      case 'OPENAI_COMPAT':
        return this.openAiCompat.completeStream(params, onDelta);
      case 'LM_STUDIO': {
        // Поток LM Studio без response_format: формат ответа задаёт системный контракт.
        let text = '';
        let usage: AdapterCompleteResult['usage'] = {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
        for await (const chunk of this.lmStudioProvider.completeStream({
          baseUrl: params.baseUrl,
          apiKey: params.apiKey,
          modelId: params.modelId,
          messages: params.messages,
          ...(params.maxOutputTokens !== undefined && { maxTokens: params.maxOutputTokens }),
        })) {
          if (chunk.delta) {
            text += chunk.delta;
            onDelta(chunk.delta);
          }
          if (chunk.usage) usage = chunk.usage;
        }
        return { text, usage };
      }
      case 'GEMINI': {
        // Interactions API: потоковый режим не подключён — ответ одной дельтой.
        const result = await this.gemini.complete(params);
        if (result.text) onDelta(result.text);
        return result;
      }
    }
  }

  private afterBudget(
    check: BudgetCheck | null,
    usage: AdapterCompleteResult['usage'],
    costUsd: number | null,
  ): void {
    if (check && this.budgets) this.budgets.afterCall(check, usage, costUsd);
  }

  /**
   * Прогноз входных токенов для бюджета: Anthropic — точный `count_tokens`,
   * остальные (и сбой `count_tokens`) — эвристика ≈ 4 символа/токен.
   */
  private async estimateTokens(
    tenantId: string,
    ref: ModelRef | undefined,
    messages: readonly LlmMessage[],
  ): Promise<number> {
    const heuristic = estimateInputTokens(messages);
    if (!ref) return heuristic;
    const provider = await this.prisma.aiProvider.findFirst({
      where: { id: ref.providerId, tenantId },
    });
    if (provider?.type !== 'ANTHROPIC' || !provider.enabled) return heuristic;
    try {
      const apiKey = provider.secretId
        ? (await this.secrets.reveal(tenantId, provider.secretId)).reveal()
        : null;
      return await this.anthropic.countTokens({
        baseUrl: provider.baseUrl,
        apiKey,
        modelId: ref.modelId,
        messages,
      });
    } catch (error) {
      this.logger.warn(`count_tokens недоступен, прогноз эвристикой: ${describeError(error)}`);
      return heuristic;
    }
  }

  /**
   * 100 % бюджета с `switch_to_local`: оставить только локальных кандидатов (Ollama/LM Studio);
   * если их нет в профиле — первая модель первого включённого локального провайдера.
   */
  private async localCandidates(
    tenantId: string,
    candidates: readonly ModelRef[],
  ): Promise<ModelRef[]> {
    const local = await this.prisma.aiProvider.findMany({
      where: { tenantId, enabled: true, type: { in: [...LOCAL_PROVIDER_TYPES] } },
      orderBy: { name: 'asc' },
    });
    const localIds = new Set(local.map((p) => p.id));
    const fromProfile = candidates.filter((c) => localIds.has(c.providerId));
    if (fromProfile.length > 0) return fromProfile;

    for (const provider of local) {
      try {
        const [first] = await this.listProviderModels(tenantId, provider.id);
        if (first) return [{ providerId: provider.id, modelId: first.id }];
      } catch (error) {
        this.logger.warn(
          `Локальный провайдер ${provider.name} недоступен: ${describeError(error)}`,
        );
      }
    }
    return [];
  }

  /**
   * Эмбеддинги через Ollama `/api/embed` (локальное развёртывание, $0). Используется как
   * запасной путь при недоступном ai-worker; размерность сверяется с коллекцией.
   */
  async embedWithOllama(params: {
    baseUrl: string;
    modelId: string;
    texts: readonly string[];
    expectedDim?: number;
  }): Promise<number[][]> {
    return this.ollama.embed(params);
  }

  private async computeCost(
    provider: ProviderType,
    modelId: string,
    usage: LlmCompleteResult['usage'],
  ): Promise<{ costUsd: number | null; costSource: 'computed' | 'unknown' }> {
    if (provider === 'OLLAMA' || provider === 'LM_STUDIO') {
      return { costUsd: 0, costSource: 'computed' };
    }

    const price = await this.prisma.modelPrice.findFirst({
      where: { provider, modelId, validFrom: { lte: new Date() } },
      orderBy: { validFrom: 'desc' },
    });
    if (!price) {
      return { costUsd: null, costSource: 'unknown' };
    }

    const usd =
      (usage.inputTokens * Number(price.inputPerMTok) +
        usage.outputTokens * Number(price.outputPerMTok) +
        usage.cacheReadTokens * Number(price.cacheReadPerMTok ?? 0) +
        usage.cacheWriteTokens * Number(price.cacheWritePerMTok ?? 0)) /
      1_000_000;

    return { costUsd: Number(usd.toFixed(8)), costSource: 'computed' };
  }
}

async function assertUpstreamOk(res: Response, provider: ProviderType): Promise<void> {
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  throw new ElsyncError(
    'PROVIDER_CHECK_FAILED',
    `Провайдер ${provider} ответил HTTP ${res.status}: ${text.slice(0, 300)}`,
    { status: res.status },
    { status: res.status === 401 || res.status === 403 ? 400 : 502 },
  );
}

function modelRefRequest(
  tenantId: string,
  request: Omit<LlmCompleteRequest, 'purpose' | 'tenantId'> & {
    purpose?: LlmCompleteRequest['purpose'];
  },
): LlmCompleteRequest {
  return {
    tenantId,
    purpose: request.purpose ?? 'element_runtime',
    messages: request.messages,
    ...(request.schema !== undefined && { schema: request.schema }),
    ...(request.maxOutputTokens !== undefined && { maxOutputTokens: request.maxOutputTokens }),
    ...(request.routineId !== undefined && { routineId: request.routineId }),
    ...(request.runId !== undefined && { runId: request.runId }),
    ...(request.nodeId !== undefined && { nodeId: request.nodeId }),
    ...(request.budget !== undefined && { budget: request.budget }),
  };
}
