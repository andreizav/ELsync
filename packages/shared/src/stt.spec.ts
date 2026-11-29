import { describe, expect, it } from 'vitest';
import {
  EmbedRequestSchema,
  EmbedResponseSchema,
  STT_MAX_BYTES,
  STT_MAX_DURATION_SEC,
  SttResponseSchema,
} from './stt.js';

describe('stt & embed contracts', () => {
  it('validates SttResponseSchema and limits', () => {
    expect(STT_MAX_BYTES).toBe(25 * 1024 * 1024);
    expect(STT_MAX_DURATION_SEC).toBe(600);
    const parsed = SttResponseSchema.parse({
      text: 'Привет, создай рутину',
      language: 'ru',
      durationSec: 3.4,
      segments: [{ start: 0, end: 3.4, text: 'Привет, создай рутину' }],
    });
    expect(parsed.language).toBe('ru');
  });

  it('validates EmbedRequestSchema and EmbedResponseSchema', () => {
    const req = EmbedRequestSchema.parse({ texts: ['поиск опыта'], mode: 'query' });
    expect(req.mode).toBe('query');

    const vec = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
    const res = EmbedResponseSchema.parse({
      vectors: [vec],
      model: 'intfloat/multilingual-e5-base',
      dim: 768,
    });
    expect(res.dim).toBe(768);
  });
});
