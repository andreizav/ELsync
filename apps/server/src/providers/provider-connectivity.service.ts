import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  MAGNITUDE_DEFAULT_BASE_URL,
  type AiProvider,
  type AvailableModelOption,
  type LocalProviderDiscovery,
  type ProviderModelInfo,
  type ProviderType,
  type TestMagnitudeRequest,
  type TestProviderConnectionResponse,
  type TestProviderRequest,
} from '@elsync/shared';
import type { AuditActor } from '../audit/audit.service.js';
import { describeError } from '../common/timeout.js';
import { LlmGatewayService } from '../usage/llm-gateway.service.js';
import { LLM_HTTP_FETCH, type HttpFetchLike } from '../usage/llm-http.js';
import { LmStudioProviderService } from './lm-studio-provider.service.js';
import { ProvidersService } from './providers.service.js';

const TEST_TIMEOUT_MS = 6_000;
/** Короткий таймаут автообнаружения: неработающий локальный сервер не должен тормозить UI. */
const DISCOVERY_TIMEOUT_MS = 1_500;

function defaultMagnitudeUrl(): string {
  return (
    process.env['ELSYNC_MAGNITUDE_URL']?.trim() ||
    process.env['ELSYNC_LMSTUDIO_URL']?.trim() ||
    MAGNITUDE_DEFAULT_BASE_URL
  );
}

/** Стандартные адреса локальных серверов; в Docker переопределяются (`host.docker.internal`). */
function localDiscoveryTargets(): Array<{ type: 'LM_STUDIO' | 'OLLAMA'; baseUrl: string }> {
  return [
    {
      type: 'LM_STUDIO',
      baseUrl: defaultMagnitudeUrl(),
    },
    {
      type: 'OLLAMA',
      baseUrl: process.env['ELSYNC_OLLAMA_URL']?.trim() || 'http://127.0.0.1:11434',
    },
  ];
}

export function isLocalProviderType(type: ProviderType): boolean {
  return type === 'OLLAMA' || type === 'LM_STUDIO';
}

function localBadge(type: ProviderType): string | undefined {
  if (type === 'LM_STUDIO') return 'Magnitude';
  if (type === 'OLLAMA') return 'Ollama';
  return undefined;
}

/**
 * Проверка связи с провайдерами и сводный список моделей (для выбора модели в UI).
 * Значения ключей сюда не попадают: для сохранённых провайдеров ключ резолвит `LlmGatewayService`.
 */
@Injectable()
export class ProviderConnectivityService {
  private readonly logger = new Logger(ProviderConnectivityService.name);
  private readonly fetchImpl: HttpFetchLike;

  constructor(
    private readonly providers: ProvidersService,
    private readonly llmGateway: LlmGatewayService,
    private readonly lmStudio: LmStudioProviderService,
    @Optional() @Inject(LLM_HTTP_FETCH) fetchImpl?: HttpFetchLike | null,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  /** Модели всех включённых провайдеров; недоступный провайдер пропускается с предупреждением. */
  async listAvailableModels(tenantId: string): Promise<AvailableModelOption[]> {
    const providers = (await this.providers.list(tenantId)).filter((p) => p.enabled);
    const lists = await Promise.all(
      providers.map(async (provider) => {
        try {
          const models = await this.llmGateway.listProviderModels(tenantId, provider.id);
          return models.map((model) => toOption(provider, model.id, model.displayName));
        } catch (error) {
          this.logger.warn(`Модели провайдера ${provider.id} недоступны: ${describeError(error)}`);
          return [];
        }
      }),
    );
    return lists.flat();
  }

  /**
   * Автообнаружение LM Studio / Ollama на стандартных адресах (только фиксированные адреса из
   * окружения, не из запроса — поэтому доступно роли `view`).
   */
  async discoverLocal(tenantId: string): Promise<LocalProviderDiscovery[]> {
    const configured = await this.providers.list(tenantId);
    return Promise.all(
      localDiscoveryTargets().map(async ({ type, baseUrl }) => {
        const res =
          type === 'LM_STUDIO'
            ? await this.lmStudio.testConnection(baseUrl, null, DISCOVERY_TIMEOUT_MS)
            : await this.testOllama(baseUrl, DISCOVERY_TIMEOUT_MS);
        const existing = configured.find((p) => p.type === type);
        return {
          type,
          baseUrl: baseUrl.replace(/\/+$/, ''),
          reachable: res.ok,
          models: res.models,
          configuredProviderId: existing?.id ?? null,
          ...(res.error !== undefined && { error: res.error }),
        };
      }),
    );
  }

  /** Проверка несохранённых настроек (форма создания провайдера). */
  async testUnsaved(body: TestProviderRequest): Promise<TestProviderConnectionResponse> {
    if (body.type === 'LM_STUDIO' || body.type === 'OPENAI_COMPAT') {
      // Оба — OpenAI-совместимый `/v1/models`.
      return this.lmStudio.testConnection(body.baseUrl, body.apiKey);
    }
    if (body.type === 'OLLAMA') return this.testOllama(body.baseUrl);
    return {
      ok: false,
      models: [],
      error: `Проверка без сохранения для ${body.type} не поддерживается — сохраните провайдера и нажмите «Проверить»`,
    };
  }

  /** Диагностика подключения к локальному Magnitude (`POST /providers/magnitude/test`). */
  async testMagnitude(body?: TestMagnitudeRequest): Promise<TestProviderConnectionResponse> {
    return this.lmStudio.testConnection(body?.baseUrl ?? defaultMagnitudeUrl(), body?.apiKey);
  }

  /** Каталог моделей локального Magnitude (`GET /providers/magnitude/models`). */
  async listMagnitudeModels(tenantId: string): Promise<ProviderModelInfo[]> {
    const providers = await this.providers.list(tenantId);
    const configured = providers.find((p) => p.type === 'LM_STUDIO' && p.enabled);
    if (configured) {
      return this.llmGateway.listProviderModels(tenantId, configured.id);
    }
    return this.lmStudio.listModels(defaultMagnitudeUrl(), null);
  }

  /** Проверка сохранённого провайдера: ключ берёт gateway, результат пишется в `lastCheck*`. */
  async testById(
    tenantId: string,
    id: string,
    actor: AuditActor,
  ): Promise<TestProviderConnectionResponse> {
    await this.providers.get(tenantId, id);
    const start = performance.now();
    const check = await this.llmGateway.checkProvider(tenantId, id, actor);
    const latencyMs = Math.round(performance.now() - start);
    if (!check.ok) {
      return {
        ok: false,
        latencyMs,
        models: [],
        ...(check.message !== undefined && { error: check.message }),
      };
    }
    const models = await this.llmGateway.listProviderModels(tenantId, id);
    return {
      ok: true,
      latencyMs,
      models: models.map((m) => ({ id: m.id, displayName: m.displayName ?? m.id })),
    };
  }

  private async testOllama(
    baseUrl?: string,
    timeoutMs = TEST_TIMEOUT_MS,
  ): Promise<TestProviderConnectionResponse> {
    const base = (baseUrl?.trim() || 'http://localhost:11434').replace(/\/+$/, '');
    const start = performance.now();
    try {
      const res = await this.fetchImpl(`${base}/api/tags`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      const latencyMs = Math.round(performance.now() - start);
      if (!res.ok) {
        return { ok: false, latencyMs, models: [], error: `Ollama ответил HTTP ${res.status}` };
      }
      const data = (await res.json()) as { models?: Array<{ name?: string }> };
      return {
        ok: true,
        latencyMs,
        models: (data.models ?? [])
          .map((m) => m.name)
          .filter((name): name is string => typeof name === 'string' && name.length > 0)
          .map((name) => ({ id: name })),
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - start),
        models: [],
        error: `Не удалось связаться с Ollama по адресу ${base}: ${describeError(error)}`,
      };
    }
  }
}

function toOption(
  provider: AiProvider,
  modelId: string,
  displayName: string | undefined,
): AvailableModelOption {
  const badge = localBadge(provider.type);
  return {
    key: `${provider.id}::${modelId}`,
    label: `${badge ? `[${badge}] ` : ''}${provider.name}: ${displayName ?? modelId}`,
    providerId: provider.id,
    providerType: provider.type,
    providerName: provider.name,
    modelId,
    isLocal: isLocalProviderType(provider.type),
    ...(badge !== undefined && { badge }),
  };
}
