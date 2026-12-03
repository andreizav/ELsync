import { describe, expect, it } from 'vitest';
import { ReplyStreamExtractor } from './reply-stream-extractor.js';

function feed(chunks: readonly string[]): string[] {
  const extractor = new ReplyStreamExtractor();
  return chunks.map((c) => extractor.push(c)).filter((v) => v !== '');
}

describe('ReplyStreamExtractor (V3-18)', () => {
  it('JSON-ответ: печатается только значение reply, escape-последовательности раскрыты', () => {
    const raw = '{"reply":"Строка 1\\nкавычка \\" и \\u0416","draftPrompt":{"goal":"ROUTINE"}}';
    const parts = feed(raw.match(/.{1,3}/gs) ?? []);
    expect(parts.join('')).toBe('Строка 1\nкавычка " и Ж');
    expect(parts.length).toBeGreaterThan(3);
  });

  it('escape, разрезанный между чанками, не теряется и не дублируется', () => {
    expect(feed(['{"reply":"a\\', 'nb\\u04', '16c"}']).join('')).toBe('a\nbЖc');
  });

  it('reply не первым ключом — печать начинается, когда ключ появился', () => {
    expect(feed(['{"openScreen":{"kind":"settings"},', '"reply":"ok"}']).join('')).toBe('ok');
  });

  it('обычный текст (не JSON) идёт как есть', () => {
    expect(feed(['  При', 'вет, ', '**мир**']).join('')).toBe('Привет, **мир**');
  });

  it('после закрывающей кавычки reply ничего не печатается', () => {
    expect(feed(['{"reply":"x"', ',"draftPrompt":{"text":"секрет"}}']).join('')).toBe('x');
  });
});
