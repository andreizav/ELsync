import { ElsyncError } from '../../common/elsync-error.js';

/**
 * Потоковые ответы адаптеров LLM (V3-18): дельты текста уходят в `LlmDeltaSink` по мере прихода
 * (Socket.IO `chat.stream.delta`, только RAM), итог — тот же `AdapterCompleteResult`, что у `complete`.
 */
export type LlmDeltaSink = (delta: string) => void;

/** Таймаут всего потока (заголовки + тело): длинный ответ печатается дольше обычного вызова. */
export const LLM_STREAM_TIMEOUT_MS = 180_000;

async function* readLines(res: Response, source: string): AsyncGenerator<string> {
  if (!res.body) {
    throw new ElsyncError(
      'LLM_STREAM_EMPTY',
      `Ответ ${source} не содержит тела потока`,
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
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        yield buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) yield buffer;
  } finally {
    reader.releaseLock();
  }
}

/** События Server-Sent Events: `{ event?, data }` (многострочный `data:` склеивается через `\n`). */
export async function* readSseEvents(
  res: Response,
  source: string,
): AsyncGenerator<{ event?: string; data: string }> {
  let event: string | undefined;
  let data: string[] = [];
  for await (const line of readLines(res, source)) {
    if (line === '') {
      if (data.length > 0) yield { ...(event !== undefined && { event }), data: data.join('\n') };
      event = undefined;
      data = [];
      continue;
    }
    if (line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    if (field === 'data') data.push(value);
  }
  if (data.length > 0) yield { ...(event !== undefined && { event }), data: data.join('\n') };
}

/** NDJSON (Ollama `/api/chat` со `stream: true`): одна JSON-строка на чанк. */
export async function* readNdjson(res: Response, source: string): AsyncGenerator<unknown> {
  for await (const line of readLines(res, source)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    yield parseStreamJson(trimmed, source);
  }
}

export function parseStreamJson(text: string, source: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ElsyncError(
      'LLM_STREAM_INVALID',
      `Невалидный JSON-чанк потока ${source}`,
      { sample: text.slice(0, 120) },
      { status: 502 },
    );
  }
}
