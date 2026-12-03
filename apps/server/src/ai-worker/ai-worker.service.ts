import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  EmbedRequestSchema,
  EmbedResponseSchema,
  STT_MAX_BYTES,
  STT_MAX_DURATION_SEC,
  SttResponseSchema,
  type ComponentHealth,
  type EmbedMode,
  type SttResponse,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError, withTimeout } from '../common/timeout.js';
import { OllamaAdapter } from '../usage/adapters/ollama.adapter.js';

export const AI_WORKER_FETCH = Symbol('AI_WORKER_FETCH');

export type FetchLike = typeof fetch;

const DEFAULT_AI_WORKER_TIMEOUT_MS = 120_000;

/** Размерность `multilingual-e5-base` — запасная модель Ollama обязана совпасть (spec §9). */
const E5_DIM = 768;

/** Ошибки ai-worker, при которых эмбеддинги уходят в Ollama `/api/embed` (если она настроена). */
const EMBED_FALLBACK_CODES = new Set(['AI_WORKER_UNAVAILABLE', 'AI_WORKER_UPSTREAM_ERROR']);

/**
 * Извлекает длительность WAV-файла по RIFF `fmt ` + `data` чанкам (без декодирования аудио).
 */
export function inspectWavDurationSec(buf: Buffer): number | null {
  if (buf.byteLength < 44) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null;

  let byteRate = 0;
  let dataBytes = 0;
  let offset = 12;

  while (offset + 8 <= buf.byteLength) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && bodyStart + 12 <= buf.byteLength) {
      byteRate = buf.readUInt32LE(bodyStart + 8);
    } else if (chunkId === 'data') {
      dataBytes = chunkSize;
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (byteRate <= 0 || dataBytes <= 0) return null;
  return dataBytes / byteRate;
}

@Injectable()
export class AiWorkerService {
  private readonly fetchImpl: FetchLike;

  constructor(@Optional() @Inject(AI_WORKER_FETCH) fetchImpl?: FetchLike | null) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  private get baseUrl(): string | null {
    const raw = process.env['AI_WORKER_URL']?.trim();
    return raw && raw.length > 0 ? raw.replace(/\/+$/, '') : null;
  }

  private get token(): string {
    return process.env['AI_WORKER_TOKEN']?.trim() ?? '';
  }

  async transcribe(params: {
    audio: Buffer;
    filename: string;
    mimeType: string;
    language?: string;
  }): Promise<SttResponse> {
    if (params.audio.byteLength === 0) {
      throw new ElsyncError('STT_AUDIO_EMPTY', 'Пустой аудиофайл', undefined, { status: 400 });
    }
    if (params.audio.byteLength > STT_MAX_BYTES) {
      throw new ElsyncError(
        'STT_AUDIO_TOO_LARGE',
        `Аудиофайл превышает лимит ${STT_MAX_BYTES} байт`,
        { sizeBytes: params.audio.byteLength, maxBytes: STT_MAX_BYTES },
        { status: 413 },
      );
    }

    const wavSec = inspectWavDurationSec(params.audio);
    if (wavSec !== null && wavSec > STT_MAX_DURATION_SEC) {
      throw new ElsyncError(
        'STT_AUDIO_TOO_LONG',
        `Длительность аудио (${wavSec.toFixed(1)} с) превышает лимит ${STT_MAX_DURATION_SEC} с`,
        { durationSec: wavSec, maxDurationSec: STT_MAX_DURATION_SEC },
        { status: 413 },
      );
    }

    const url = this.requireBaseUrl();
    const form = new FormData();
    const blob = new Blob([new Uint8Array(params.audio)], {
      type: params.mimeType || 'audio/wav',
    });
    form.set('file', blob, params.filename || 'audio.wav');
    if (params.language) {
      form.set('language', params.language);
    }

    const headers: Record<string, string> = {};
    if (this.token) headers['x-ai-worker-token'] = this.token;

    let res: Response;
    try {
      res = await this.fetchImpl(`${url}/stt`, {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(DEFAULT_AI_WORKER_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ElsyncError(
        'AI_WORKER_UNAVAILABLE',
        `ai-worker недоступен: ${describeError(error)}`,
        undefined,
        { status: 503 },
      );
    }

    if (!res.ok) {
      await this.throwUpstreamError(res, 'STT');
    }

    const parsed = SttResponseSchema.parse(await res.json());
    if (parsed.durationSec > STT_MAX_DURATION_SEC) {
      throw new ElsyncError(
        'STT_AUDIO_TOO_LONG',
        `Длительность аудио (${parsed.durationSec} с) превышает лимит ${STT_MAX_DURATION_SEC} с`,
        { durationSec: parsed.durationSec, maxDurationSec: STT_MAX_DURATION_SEC },
        { status: 413 },
      );
    }
    return parsed;
  }

  /**
   * Эмбеддинги: ai-worker `/embed` → при недоступности (сеть / 5xx) — Ollama `/api/embed`
   * (`ELSYNC_EMBED_FALLBACK_OLLAMA_URL` + `ELSYNC_EMBED_FALLBACK_MODEL`, V3-17). Запасная модель —
   * E5 той же размерности 768; префиксы `query: ` / `passage: ` добавляются здесь, как в ai-worker.
   */
  async embed(texts: readonly string[], mode: EmbedMode): Promise<number[][]> {
    if (texts.length === 0) return [];
    try {
      return await this.embedViaWorker(texts, mode);
    } catch (error) {
      const fallback = this.embedFallback;
      if (!fallback || !(error instanceof ElsyncError) || !EMBED_FALLBACK_CODES.has(error.code)) {
        throw error;
      }
      return new OllamaAdapter(this.fetchImpl).embed({
        baseUrl: fallback.url,
        modelId: fallback.model,
        texts: texts.map((t) => `${mode}: ${t}`),
        expectedDim: E5_DIM,
      });
    }
  }

  private get embedFallback(): { url: string; model: string } | null {
    const url = process.env['ELSYNC_EMBED_FALLBACK_OLLAMA_URL']?.trim();
    const model = process.env['ELSYNC_EMBED_FALLBACK_MODEL']?.trim();
    return url && model ? { url, model } : null;
  }

  private async embedViaWorker(texts: readonly string[], mode: EmbedMode): Promise<number[][]> {
    const req = EmbedRequestSchema.parse({ texts: [...texts], mode });
    const url = this.requireBaseUrl();

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.token) headers['x-ai-worker-token'] = this.token;

    let res: Response;
    try {
      res = await this.fetchImpl(`${url}/embed`, {
        method: 'POST',
        headers,
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(DEFAULT_AI_WORKER_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ElsyncError(
        'AI_WORKER_UNAVAILABLE',
        `ai-worker недоступен: ${describeError(error)}`,
        undefined,
        { status: 503 },
      );
    }

    if (!res.ok) {
      await this.throwUpstreamError(res, 'EMBED');
    }

    const parsed = EmbedResponseSchema.parse(await res.json());
    return parsed.vectors;
  }

  async health(timeoutMs: number): Promise<ComponentHealth> {
    const url = this.baseUrl;
    if (!url) {
      return { status: 'down', message: 'AI_WORKER_URL не задан' };
    }
    try {
      const res = await withTimeout(
        this.fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) }),
        timeoutMs,
        'ai-worker',
      );
      if (!res.ok) {
        return { status: 'down', message: `HTTP ${res.status}` };
      }
      const body = (await res.json()) as { status?: string };
      return body.status === 'ok'
        ? { status: 'ok' }
        : { status: 'degraded', message: `status=${String(body.status ?? 'unknown')}` };
    } catch (error) {
      return { status: 'down', message: describeError(error) };
    }
  }

  private requireBaseUrl(): string {
    const url = this.baseUrl;
    if (!url) {
      throw new ElsyncError('AI_WORKER_UNAVAILABLE', 'AI_WORKER_URL не настроен', undefined, {
        status: 503,
      });
    }
    return url;
  }

  private async throwUpstreamError(res: Response, kind: 'STT' | 'EMBED'): Promise<never> {
    const text = await res.text().catch(() => '');
    if (res.status === 413) {
      throw new ElsyncError(
        kind === 'STT' ? 'STT_AUDIO_TOO_LARGE' : 'AI_WORKER_PAYLOAD_TOO_LARGE',
        text || 'Превышен допустимый размер/длительность аудио',
        undefined,
        { status: 413 },
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new ElsyncError(
        'AI_WORKER_UNAUTHORIZED',
        'ai-worker отклонил токен AI_WORKER_TOKEN',
        { upstreamStatus: res.status },
        { status: 502 },
      );
    }
    if (res.status >= 400 && res.status < 500) {
      throw new ElsyncError(
        'AI_WORKER_BAD_REQUEST',
        `ai-worker вернул HTTP ${res.status}: ${text.slice(0, 300)}`,
        { upstreamStatus: res.status },
        { status: res.status },
      );
    }
    throw new ElsyncError(
      'AI_WORKER_UPSTREAM_ERROR',
      `ai-worker вернул ошибку HTTP ${res.status}`,
      { upstreamStatus: res.status, body: text.slice(0, 300) },
      { status: 502 },
    );
  }
}
