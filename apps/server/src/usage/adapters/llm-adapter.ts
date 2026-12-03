import type { JsonSchema } from '@elsync/shared';
import { ElsyncError } from '../../common/elsync-error.js';
import { describeError } from '../../common/timeout.js';
import type { LlmCompleteResult, LlmMessage } from '../../nodes/node-handler.js';
import type { HttpFetchLike } from '../llm-http.js';

/**
 * Общие части HTTP-адаптеров LLM (V3-17): адаптер — чистый класс поверх подменяемого `fetch`,
 * без Prisma/секретов, поэтому тестируется на HTTP-моках. Ключ приходит уже раскрытым из шлюза.
 */

export const DEFAULT_LLM_TIMEOUT_MS = 60_000;

export type LlmUsage = LlmCompleteResult['usage'];

export interface AdapterCompleteParams {
  baseUrl: string | null;
  apiKey: string | null;
  modelId: string;
  messages: readonly LlmMessage[];
  schema?: JsonSchema | undefined;
}

export interface AdapterCompleteResult {
  text: string;
  data?: unknown;
  usage: LlmUsage;
}

/** Ошибка, после которой шлюз пробует следующий кандидат профиля (429 / 5xx / сеть / refusal). */
export class FallbackableLlmError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** `fetch` с таймаутом; сетевой сбой → `LLM_NETWORK_ERROR` (кандидат для fallback). */
export async function llmFetch(
  fetchImpl: HttpFetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new FallbackableLlmError('LLM_NETWORK_ERROR', describeError(error));
  }
}

export async function assertAdapterHttpResponse(res: Response): Promise<void> {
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

export function requireProviderBaseUrl(baseUrl: string | null, type: string): string {
  if (!baseUrl || baseUrl.trim() === '') {
    throw new ElsyncError(
      'PROVIDER_CONFIG_INVALID',
      `Провайдер ${type} требует baseUrl`,
      { type },
      { status: 400 },
    );
  }
  return baseUrl.replace(/\/+$/, '');
}

export function trimBase(baseUrl: string | null, fallback: string): string {
  return (baseUrl ?? fallback).replace(/\/+$/, '');
}

export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Разобранный ответ при Structured Outputs; без схемы — `undefined`. */
export function structuredData(text: string, schema: JsonSchema | undefined): unknown {
  return schema ? tryParseJson(text) : undefined;
}

export function zeroUsage(): LlmUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

/** Эвристика прогноза входных токенов (≈ 4 символа на токен), если точного `count_tokens` нет. */
export function estimateInputTokens(messages: readonly LlmMessage[]): number {
  const chars = messages.reduce((sum, m) => sum + m.content.length, 0);
  return Math.ceil(chars / 4);
}
