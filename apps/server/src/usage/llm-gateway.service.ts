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
} from '../elements/element-handler.js';

import { LLM_HTTP_FETCH, type HttpFetchLike } from './llm-http.js';

export { LLM_HTTP_FETCH, type HttpFetchLike };

class FallbackableLlmError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const ANTHROPIC_BASE = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';

/**
 * Единый шлюз ИИ-провайдеров (§11.1, T08a):
 * - маршрутизация `primary -> fallbacks` при 429 / 5xx / timeout / refusal;
 * - список моделей из API провайдера (`GET /providers/:id/models`) и проверка (`POST /providers/:id/check`);
 * - запись `TokenUsage` + расчёт `costUsd` по `ModelPrice` (`computed` или `unknown`, Ollama = `0`).
 */
@Injectable()
export class LlmGatewayService implements LlmGateway {
  private readonly logger = new Logger(LlmGatewayService.name);
  private readonly fetchImpl: HttpFetchLike;
  private readonly lmStudioProvider: LmStudioProviderService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
    @Optional() @Inject(LLM_HTTP_FETCH) fetchImpl?: HttpFetchLike | null,
    @Optional() @Inject(LmStudioProviderService) lmStudioProvider?: LmStudioProviderService | null,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
    this.lmStudioProvider = lmStudioProvider ?? new LmStudioProviderService(this.fetchImpl);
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
      const base = (provider.baseUrl ?? ANTHROPIC_BASE).replace(/\/+$/, '');
      const res = await this.safeFetch(`${base}/v1/models`, {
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
      const base = requireProviderBaseUrl(provider.baseUrl, 'OLLAMA').replace(/\/+$/, '');
      const res = await this.safeFetch(`${base}/api/tags`, {});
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
      const base = requireProviderBaseUrl(provider.baseUrl, 'OPENAI_COMPAT').replace(/\/+$/, '');
      const res = await this.safeFetch(`${base}/v1/models`, {
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      });
      await assertUpstreamOk(res, provider.type);
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      return (body.data ?? [])
        .filter((m): m is { id: string } => typeof m.id === 'string')
        .map((m) => ({ id: m.id }));
    }

    // GEMINI (через адаптер / Gemini REST models list)
    const base = (provider.baseUrl ?? 'https://generativelanguage.googleapis.com').replace(
      /\/+$/,
      '',
    );
    const url = new URL(`${base}/v1beta/models`);
    if (apiKey) url.searchParams.set('key', apiKey);
    const res = await this.safeFetch(url.toString(), {});
    await assertUpstreamOk(res, provider.type);
    const body = (await res.json()) as {
      models?: Array<{ name?: string; displayName?: string }>;
    };
    return (body.models ?? [])
      .filter((m): m is { name: string; displayName?: string } => typeof m.name === 'string')
      .map((m) => ({
        id: m.name.replace(/^models\//, ''),
        ...(m.displayName !== undefined && { displayName: m.displayName }),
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
    const profile = await this.prisma.modelProfile.findUnique({
      where: { tenantId_purpose: { tenantId, purpose: request.purpose } },
    });

    const primaryParsed = ModelRefSchema.nullable().safeParse(profile?.primary ?? null);
    const fallbacksParsed = z
      .array(ModelRefSchema)
      .catch([])
      .parse(profile?.fallbacks ?? []);
    const candidates: ModelRef[] = [
      ...(primaryParsed.success && primaryParsed.data ? [primaryParsed.data] : []),
      ...fallbacksParsed,
    ];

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
    return this.executeCandidates(
      tenantId,
      [ref],
      {
        tenantId,
        purpose: request.purpose ?? 'element_runtime',
        messages: request.messages,
        ...(request.schema !== undefined && { schema: request.schema }),
        ...(request.routineId !== undefined && { routineId: request.routineId }),
        ...(request.runId !== undefined && { runId: request.runId }),
        ...(request.nodeId !== undefined && { nodeId: request.nodeId }),
      },
      source,
    );
  }

  private async executeCandidates(
    tenantId: string,
    candidates: readonly ModelRef[],
    request: LlmCompleteRequest,
    source: string,
  ): Promise<LlmCompleteResult> {
    let lastFallbackErr: FallbackableLlmError | null = null;

    for (const ref of candidates) {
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
        const raw = await this.invokeProviderAdapter({
          providerType: provider.type,
          baseUrl: provider.baseUrl,
          apiKey,
          modelId: ref.modelId,
          messages: request.messages,
          schema: request.schema,
        });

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
            inputTokens: raw.usage.inputTokens,
            outputTokens: raw.usage.outputTokens,
            cacheReadTokens: raw.usage.cacheReadTokens,
            cacheWriteTokens: raw.usage.cacheWriteTokens,
            costUsd: cost.costUsd,
            costSource: cost.costSource,
          },
        });

        this.realtime.publish(tenantId, 'usage.updated', {
          provider: provider.type,
          modelId: ref.modelId,
          inputTokens: raw.usage.inputTokens,
          outputTokens: raw.usage.outputTokens,
          costUsd: cost.costUsd,
        });

        return {
          provider: provider.type,
          modelId: ref.modelId,
          text: raw.text,
          ...(raw.data !== undefined && { data: raw.data }),
          tokenUsageId: usageRow.id,
          costUsd: cost.costUsd,
          costSource: cost.costSource,
          usage: raw.usage,
        };
      } catch (error) {
        if (error instanceof FallbackableLlmError) {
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
    schema?: JsonSchema;
  }): Promise<{
    text: string;
    data?: unknown;
    usage: LlmCompleteResult['usage'];
  }> {
    if (params.providerType === 'ANTHROPIC') {
      const base = (params.baseUrl ?? ANTHROPIC_BASE).replace(/\/+$/, '');
      const systemMsgs = params.messages.filter((m) => m.role === 'system').map((m) => m.content);
      const chatMsgs = params.messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.content }));

      const res = await this.safeFetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': params.apiKey ?? '',
          'anthropic-version': ANTHROPIC_VERSION,
        },
        body: JSON.stringify({
          model: params.modelId,
          max_tokens: 4096,
          ...(systemMsgs.length > 0 && { system: systemMsgs.join('\n\n') }),
          messages: chatMsgs,
          ...(params.schema && {
            output_config: {
              format: { type: 'json_schema', schema: params.schema },
            },
          }),
        }),
      });
      await assertAdapterHttpResponse(res);

      const json = (await res.json()) as {
        stop_reason?: string;
        content?: Array<{ type?: string; text?: string }>;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number;
          cache_creation_input_tokens?: number;
        };
      };

      if (json.stop_reason === 'refusal') {
        throw new FallbackableLlmError(
          'LLM_REFUSAL',
          `Anthropic вернул stop_reason=refusal для ${params.modelId}`,
        );
      }

      const text = (json.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('');

      const data = params.schema ? tryParseJson(text) : undefined;
      return {
        text,
        ...(data !== undefined && { data }),
        usage: {
          inputTokens: json.usage?.input_tokens ?? 0,
          outputTokens: json.usage?.output_tokens ?? 0,
          cacheReadTokens: json.usage?.cache_read_input_tokens ?? 0,
          cacheWriteTokens: json.usage?.cache_creation_input_tokens ?? 0,
        },
      };
    }

    if (params.providerType === 'OLLAMA') {
      const base = requireProviderBaseUrl(params.baseUrl, 'OLLAMA').replace(/\/+$/, '');
      const res = await this.safeFetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: params.modelId,
          messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
          stream: false,
          ...(params.schema && { format: params.schema }),
        }),
      });
      await assertAdapterHttpResponse(res);
      const json = (await res.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const text = json.message?.content ?? '';
      const data = params.schema ? tryParseJson(text) : undefined;
      return {
        text,
        ...(data !== undefined && { data }),
        usage: {
          inputTokens: json.prompt_eval_count ?? 0,
          outputTokens: json.eval_count ?? 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      };
    }

    if (params.providerType === 'OPENAI_COMPAT') {
      const base = requireProviderBaseUrl(params.baseUrl, 'OPENAI_COMPAT').replace(/\/+$/, '');
      const res = await this.safeFetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(params.apiKey && { authorization: `Bearer ${params.apiKey}` }),
        },
        body: JSON.stringify({
          model: params.modelId,
          messages: params.messages,
          ...(params.schema && {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'output', schema: params.schema, strict: true },
            },
          }),
        }),
      });
      await assertAdapterHttpResponse(res);
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string; refusal?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const choice = json.choices?.[0]?.message;
      if (choice?.refusal) {
        throw new FallbackableLlmError('LLM_REFUSAL', choice.refusal);
      }
      const text = choice?.content ?? '';
      const data = params.schema ? tryParseJson(text) : undefined;
      return {
        text,
        ...(data !== undefined && { data }),
        usage: {
          inputTokens: json.usage?.prompt_tokens ?? 0,
          outputTokens: json.usage?.completion_tokens ?? 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      };
    }

    if (params.providerType === 'LM_STUDIO') {
      return this.lmStudioProvider.complete({
        baseUrl: params.baseUrl,
        apiKey: params.apiKey,
        modelId: params.modelId,
        messages: params.messages,
        schema: params.schema,
      });
    }

    // GEMINI Interactions API adapter stub (Фаза 1 без реального SDK-вызова, §11.1)
    throw new ElsyncError(
      'GEMINI_ADAPTER_NOT_ENABLED',
      'Адаптер Gemini Interactions API не активирован в Фазе 1 (§11.1, §17 #7)',
      { modelId: params.modelId },
      { status: 501 },
    );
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

  private async safeFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    } catch (error) {
      throw new FallbackableLlmError('LLM_NETWORK_ERROR', describeError(error));
    }
  }
}

function requireProviderBaseUrl(baseUrl: string | null, type: string): string {
  if (!baseUrl || baseUrl.trim() === '') {
    throw new ElsyncError(
      'PROVIDER_CONFIG_INVALID',
      `Провайдер ${type} требует baseUrl`,
      { type },
      { status: 400 },
    );
  }
  return baseUrl;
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

async function assertAdapterHttpResponse(res: Response): Promise<void> {
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  if (res.status === 429 || res.status >= 500) {
    throw new FallbackableLlmError(
      res.status === 429 ? 'LLM_RATE_LIMITED' : 'LLM_UPSTREAM_5XX',
      `HTTP ${res.status}: ${text.slice(0, 300)}`,
      { status: res.status },
    );
  }
  throw new ElsyncError(
    'LLM_REQUEST_FAILED',
    `Ошибка провайдера HTTP ${res.status}: ${text.slice(0, 300)}`,
    { status: res.status },
    { status: res.status >= 400 && res.status < 500 ? 400 : 502 },
  );
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
