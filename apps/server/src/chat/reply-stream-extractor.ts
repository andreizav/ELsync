/**
 * V3-18: видимый текст ответа из потока модели. Read-Only чат просит Structured Output
 * `{ reply, draftPrompt?, openScreen? }`, поэтому сырой поток — это JSON; пользователю печатается
 * только строковое значение `reply` по мере прихода (с раскрытием escape-последовательностей).
 * Если модель отвечает обычным текстом (первый значимый символ не `{`) — поток идёт как есть.
 * Итоговый ответ всё равно разбирается целиком (`extractChatAssistantReply` + Zod).
 */
export class ReplyStreamExtractor {
  private buffer = '';
  private mode: 'detect' | 'raw' | 'json' = 'detect';
  /** Позиция начала значения `reply` в буфере (после открывающей кавычки). */
  private valueStart = -1;
  /** Сколько символов буфера значения уже разобрано. */
  private cursor = -1;
  private closed = false;

  /** Добавить кусок сырого потока; вернуть новую видимую часть (может быть пустой). */
  push(chunk: string): string {
    this.buffer += chunk;
    if (this.mode === 'detect') {
      const first = this.buffer.trimStart()[0];
      if (first === undefined) return '';
      if (first !== '{') {
        this.mode = 'raw';
        return this.buffer.trimStart();
      }
      this.mode = 'json';
    }
    if (this.mode === 'raw') return chunk;
    return this.advanceJson();
  }

  private advanceJson(): string {
    if (this.closed) return '';
    if (this.valueStart < 0) {
      const match = /"reply"\s*:\s*"/.exec(this.buffer);
      if (!match) return '';
      this.valueStart = match.index + match[0].length;
      this.cursor = this.valueStart;
    }
    let out = '';
    while (this.cursor < this.buffer.length) {
      const ch = this.buffer[this.cursor];
      if (ch === '"') {
        this.closed = true;
        break;
      }
      if (ch !== '\\') {
        out += ch;
        this.cursor += 1;
        continue;
      }
      const next = this.buffer[this.cursor + 1];
      if (next === undefined) break; // escape разрезан чанком — ждём продолжения
      if (next === 'u') {
        const hex = this.buffer.slice(this.cursor + 2, this.cursor + 6);
        if (hex.length < 4) break;
        out += /^[0-9a-fA-F]{4}$/.test(hex) ? String.fromCharCode(parseInt(hex, 16)) : '';
        this.cursor += 6;
        continue;
      }
      out += ESCAPES[next] ?? next;
      this.cursor += 2;
    }
    return out;
  }
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  '"': '"',
  '\\': '\\',
  '/': '/',
};
