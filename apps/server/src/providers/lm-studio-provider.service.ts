import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  normalizeMagnitudeBaseUrl,
  type JsonSchema,
  type ProviderModelInfo,
  type TestProviderConnectionResponse,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import type { LlmCompleteResult, LlmMessage } from '../nodes/node-handler.js';
import { LLM_HTTP_FETCH, type HttpFetchLike } from '../usage/llm-http.js';

export interface LmStudioCompleteParams {
  baseUrl?: string | null;
  apiKey?: string | null;
  modelId: string;
  messages: readonly LlmMessage[];
  schema?: JsonSchema;
  temperature?: number;
  maxTokens?: number;
}

export interface LmStudioStreamChunk {
  delta: string;
  done: boolean;
  usage?: LlmCompleteResult['usage'];
}

const DEFAULT_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 10_000;

function resolveCompletionTimeoutMs(): number {
  const raw = Number(process.env['ELSYNC_LOCAL_LLM_TIMEOUT_MS']);
  return Number.isFinite(raw) && raw >= 5_000 ? Math.round(raw) : DEFAULT_TIMEOUT_MS;
}

function magnitudeReasoningPayload(normalizedUrl: string): Record<string, unknown> {
  if (!normalizedUrl.endsWith('/inference/v1')) return {};
  const effort = process.env['ELSYNC_MAGNITUDE_REASONING_EFFORT']?.trim() || 'low';
  return effort === 'default' ? {} : { reasoning_effort: effort };
}

/**
 * Кандидаты базового URL для локального Magnitude / OpenAI-compatible сервера:
 * 1) сам нормализованный адрес;
 * 2) для LAN/Tailscale/нестандартного порта без `/inference` — вариант `/inference/v1` (защита от SPA HTML);
 * 3) для `127.0.0.1`/`localhost` — fallback на `host.docker.internal` (если сервер запущен в Docker).
 */
export function buildLocalCandidateBaseUrls(normalizedUrl: string): string[] {
  const out: string[] = [];
  const push = (u: string): void => {
    if (!out.includes(u)) out.push(u);
  };
  push(normalizedUrl);
  if (normalizedUrl.endsWith('/v1') && !normalizedUrl.endsWith('/inference/v1')) {
    push(normalizedUrl.replace(/\/v1$/, '/inference/v1'));
  }
  const dockerSwap = (u: string): string | null =>
    /^https?:\/\/(?:127\.0\.0\.1|localhost)(?=[:/]|$)/i.test(u)
      ? u.replace(/^(https?:\/\/)(?:127\.0\.0\.1|localhost)/i, '$1host.docker.internal')
      : null;
  for (const existing of [...out]) {
    const swapped = dockerSwap(existing);
    if (swapped) push(swapped);
  }
  return out;
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

/**
 * Адаптер локального провайдера LM Studio (OpenAI-compatible server).
 * По умолчанию: http://localhost:1234/v1.
 * Поддерживает:
 * - обнаружение загруженных моделей (/v1/models)
 * - проверку связи с замером latencyMs
 * - генерацию ответов (/v1/chat/completions) со Structured Outputs (json_schema) и graceful fallback
 * - потоковую передачу токенов (SSE streaming)
 * - нулевую стоимость (costUsd = 0) для token_usage
 */
@Injectable()
export class LmStudioProviderService {
  private readonly logger = new Logger(LmStudioProviderService.name);
  private readonly fetchImpl: HttpFetchLike;

  constructor(@Optional() @Inject(LLM_HTTP_FETCH) fetchImpl?: HttpFetchLike | null) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  normalizeBaseUrl(url?: string | null): string {
    return normalizeMagnitudeBaseUrl(url);
  }

  async testConnection(
    baseUrl?: string | null,
    apiKey?: string | null,
    timeoutMs = TEST_TIMEOUT_MS,
  ): Promise<TestProviderConnectionResponse> {
    const normalizedUrl = this.normalizeBaseUrl(baseUrl);
    const candidates = buildLocalCandidateBaseUrls(normalizedUrl);
    const start = performance.now();
    let lastError = '';

    for (const candidate of candidates) {
      try {
        const res = await this.fetchImpl(`${candidate}/models`, {
          method: 'GET',
          headers: this.buildHeaders(apiKey),
          signal: AbortSignal.timeout(timeoutMs),
        });

        const latencyMs = Math.round(performance.now() - start);

        if (!res.ok) {
          const errorText = await res.text().catch(() => '');
          lastError = `Magnitude ответил ошибкой HTTP ${res.status}: ${errorText || res.statusText}`;
          continue;
        }

        const contentType = res.headers?.get?.('content-type') ?? '';
        if (contentType.includes('text/html')) {
          lastError = `По адресу ${candidate}/models получена HTML-страница вместо JSON API`;
          continue;
        }

        const body = (await res.json()) as {
          data?: Array<{
            id?: string;
            name?: string;
            owned_by?: string;
            context_length?: unknown;
            max_context_length?: unknown;
            top_provider?: { context_length?: unknown };
          }>;
        };

        const models = (body.data ?? [])
          .filter((m): m is typeof m & { id: string } => typeof m.id === 'string')
          .map((m) => {
            const ctx = [
              m.context_length,
              m.max_context_length,
              m.top_provider?.context_length,
            ].find((v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0);
            return {
              id: m.id,
              ...(m.owned_by !== undefined && { ownedBy: m.owned_by }),
              displayName: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.id,
              ...(ctx !== undefined && { contextWindow: ctx }),
            };
          });

        return {
          ok: true,
          latencyMs,
          models,
        };
      } catch (error) {
        const errMsg = describeError(error);
        this.logger.debug(`Magnitude connection test failed at ${candidate}: ${errMsg}`);
        lastError = `Не удалось связаться с Magnitude по адресу ${normalizedUrl}. Убедитесь, что сервер запущен: ${errMsg}`;
      }
    }

    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      models: [],
      error:
        lastError ||
        `Не удалось связаться с Magnitude по адресу ${normalizedUrl}. Убедитесь, что сервер запущен.`,
    };
  }

  async listModels(baseUrl?: string | null, apiKey?: string | null): Promise<ProviderModelInfo[]> {
    const normalizedUrl = this.normalizeBaseUrl(baseUrl);
    try {
      const res = await this.fetchImpl(`${normalizedUrl}/models`, {
        method: 'GET',
        headers: this.buildHeaders(apiKey),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });

      if (!res.ok) {
        const err = await res.text().catch(() => '');
        throw new ElsyncError(
          'LM_STUDIO_ERROR',
          `Magnitude вернул статус ${res.status}: ${err || res.statusText}`,
          { url: normalizedUrl, status: res.status },
          { status: 502 },
        );
      }

      const body = (await res.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          owned_by?: string;
          context_length?: unknown;
          max_context_length?: unknown;
          top_provider?: { context_length?: unknown };
        }>;
      };

      const valid = (body.data ?? [])
        .filter((m): m is typeof m & { id: string } => typeof m.id === 'string')
        // Эмбеддинг-модели (`text-embedding-*`) не умеют chat/completions — в выбор модели не попадают.
        .filter((m) => !/embed/i.test(m.id));

      const needsLegacyContext = valid.some(
        (m) =>
          typeof m.context_length !== 'number' &&
          typeof m.max_context_length !== 'number' &&
          typeof m.top_provider?.context_length !== 'number',
      );
      const contextWindows = needsLegacyContext
        ? await this.loadContextWindows(normalizedUrl, apiKey)
        : new Map<string, number>();

      return valid.map((m) => {
        const inlineCtx = [
          m.context_length,
          m.max_context_length,
          m.top_provider?.context_length,
        ].find((v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0);
        const contextWindow = inlineCtx ?? contextWindows.get(m.id);
        return {
          id: m.id,
          displayName: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.id,
          ...(contextWindow !== undefined && { contextWindow }),
        };
      });
    } catch (error) {
      if (error instanceof ElsyncError) throw error;
      throw new ElsyncError(
        'LM_STUDIO_UNREACHABLE',
        `Не удалось получить список моделей Magnitude по адресу ${normalizedUrl}: ${describeError(error)}`,
        { url: normalizedUrl },
        { status: 503 },
      );
    }
  }

  /**
   * V3-11b: окно контекста из нативного REST LM Studio (`/api/v0/models`: загруженное окно, иначе
   * максимальное). Необязательная подсказка UI — сбой или старая версия LM Studio дают пустую карту.
   */
  private async loadContextWindows(
    normalizedUrl: string,
    apiKey?: string | null,
  ): Promise<Map<string, number>> {
    const root = normalizedUrl.replace(/\/v1$/, '');
    const windows = new Map<string, number>();
    try {
      const res = await this.fetchImpl(`${root}/api/v0/models`, {
        method: 'GET',
        headers: this.buildHeaders(apiKey),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
      if (!res.ok) return windows;
      const body = (await res.json()) as {
        data?: Array<{
          id?: unknown;
          loaded_context_length?: unknown;
          max_context_length?: unknown;
        }>;
      };
      for (const m of body.data ?? []) {
        const size = [m.loaded_context_length, m.max_context_length].find(
          (v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0,
        );
        if (typeof m.id === 'string' && size !== undefined) windows.set(m.id, size);
      }
    } catch (error) {
      this.logger.debug(`LM Studio /api/v0/models недоступен: ${describeError(error)}`);
    }
    return windows;
  }

  async complete(params: LmStudioCompleteParams): Promise<{
    text: string;
    data?: unknown;
    usage: LlmCompleteResult['usage'];
  }> {
    const normalizedUrl = this.normalizeBaseUrl(params.baseUrl);

    // 1. Попытка вызова с response_format (если передан schema)
    if (params.schema) {
      try {
        return await this.sendChatCompletion(normalizedUrl, params, true);
      } catch (error) {
        // Fallback — только когда сервер отверг сам запрос (response_format не поддержан);
        // таймауты, 5xx и недоступность не повторяем, чтобы не удваивать ожидание.
        const status =
          error instanceof ElsyncError
            ? (error.details as { status?: unknown } | undefined)?.status
            : undefined;
        if (status !== 400 && status !== 422) throw error;
        this.logger.warn(
          `LM Studio: strict json_schema не поддержан моделью ${params.modelId}, включаем fallback: ${describeError(error)}`,
        );
        // Fallback: запрос без response_format, схема в системном промпте
        return await this.sendChatCompletion(normalizedUrl, params, false);
      }
    }

    return await this.sendChatCompletion(normalizedUrl, params, false);
  }

  async *completeStream(params: LmStudioCompleteParams): AsyncIterable<LmStudioStreamChunk> {
    const normalizedUrl = this.normalizeBaseUrl(params.baseUrl);
    const body = {
      model: params.modelId,
      messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
      temperature: params.temperature ?? 0.7,
      stream: true,
      ...magnitudeReasoningPayload(normalizedUrl),
      ...(params.maxTokens && { max_tokens: params.maxTokens }),
    };

    const res = await this.fetchImpl(`${normalizedUrl}/chat/completions`, {
      method: 'POST',
      headers: this.buildHeaders(params.apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(resolveCompletionTimeoutMs()),
    });

    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new ElsyncError(
        'LM_STUDIO_STREAM_FAILED',
        `Ошибка при открытии SSE стрима LM Studio: ${res.status} ${err || res.statusText}`,
        { status: res.status },
        { status: 502 },
      );
    }

    if (!res.body) {
      throw new ElsyncError(
        'LM_STUDIO_STREAM_FAILED',
        'Ответ LM Studio не содержит тела потока (body is null)',
        undefined,
        { status: 502 },
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith(':')) continue;
          if (trimmed === 'data: [DONE]') {
            yield { delta: '', done: true };
            return;
          }
          if (trimmed.startsWith('data: ')) {
            const dataStr = trimmed.slice('data: '.length).trim();
            try {
              const parsed = JSON.parse(dataStr) as {
                choices?: Array<{ delta?: { content?: string } }>;
                usage?: { prompt_tokens?: number; completion_tokens?: number };
              };
              const content = parsed.choices?.[0]?.delta?.content ?? '';
              if (content) {
                yield { delta: content, done: false };
              }
              if (parsed.usage) {
                yield {
                  delta: '',
                  done: false,
                  usage: {
                    inputTokens: parsed.usage.prompt_tokens ?? 0,
                    outputTokens: parsed.usage.completion_tokens ?? 0,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                  },
                };
              }
            } catch {
              // Игнорируем невалидные фрагменты JSON внутри SSE
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    yield { delta: '', done: true };
  }

  private async sendChatCompletion(
    normalizedUrl: string,
    params: LmStudioCompleteParams,
    useStructuredOutputs: boolean,
  ): Promise<{
    text: string;
    data?: unknown;
    usage: LlmCompleteResult['usage'];
  }> {
    let messages = params.messages.map((m) => ({ role: m.role, content: m.content }));

    if (params.schema && !useStructuredOutputs) {
      const schemaPrompt = `ВНИМАНИЕ: Верни результат СТРОГО в формате валидного JSON по схеме:\n${JSON.stringify(params.schema, null, 2)}\nОтвет должен содержать ТОЛЬКО JSON без markdown оформления.`;
      messages = [{ role: 'system', content: schemaPrompt }, ...messages];
    }

    const body: Record<string, unknown> = {
      model: params.modelId,
      messages,
      temperature: params.temperature ?? 0.7,
      stream: false,
      ...magnitudeReasoningPayload(normalizedUrl),
      ...(params.maxTokens && { max_tokens: params.maxTokens }),
      ...(useStructuredOutputs &&
        params.schema && {
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'output',
              schema: params.schema,
              strict: false,
            },
          },
        }),
    };

    const res = await this.fetchImpl(`${normalizedUrl}/chat/completions`, {
      method: 'POST',
      headers: this.buildHeaders(params.apiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(resolveCompletionTimeoutMs()),
    });

    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new ElsyncError(
        'LM_STUDIO_ERROR',
        `Ошибка LM Studio HTTP ${res.status}: ${err || res.statusText}`,
        { status: res.status, url: normalizedUrl },
        { status: 502 },
      );
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string; refusal?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const choice = json.choices?.[0]?.message;
    if (choice?.refusal) {
      throw new ElsyncError('LLM_REFUSAL', choice.refusal, { modelId: params.modelId });
    }

    const text = choice?.content ?? '';
    const data = params.schema ? tryParseJson(text) : undefined;

    // Подсчёт токенов с fallback-оценкой (~4 символа на токен), если провайдер не вернул usage
    const totalCharsInput = params.messages.reduce((acc, m) => acc + m.content.length, 0);
    const inputTokens = json.usage?.prompt_tokens ?? Math.ceil(totalCharsInput / 4);
    const outputTokens = json.usage?.completion_tokens ?? Math.ceil(text.length / 4);

    return {
      text,
      ...(data !== undefined && { data }),
      usage: {
        inputTokens,
        outputTokens,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  }

  private buildHeaders(apiKey?: string | null): Record<string, string> {
    const key = apiKey && apiKey.trim().length > 0 ? apiKey.trim() : 'lm-studio';
    return {
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
    };
  }
}
