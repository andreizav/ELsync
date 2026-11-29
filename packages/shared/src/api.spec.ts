import { describe, expect, it } from 'vitest';
import { HealthResponseSchema } from './api.js';

const valid = {
  status: 'ok',
  version: '0.1.0',
  gitCommit: '2ba2828',
  publishing: false,
  components: {},
};

describe('HealthResponseSchema', () => {
  it('принимает минимальный ответ T01', () => {
    expect(HealthResponseSchema.parse(valid)).toEqual(valid);
  });

  it('принимает gitCommit = null и известные компоненты', () => {
    const parsed = HealthResponseSchema.parse({
      ...valid,
      gitCommit: null,
      components: { db: { status: 'ok' }, aiWorker: { status: 'down', message: 'timeout' } },
    });
    expect(parsed.components.aiWorker?.status).toBe('down');
  });

  it.each([
    ['неизвестный статус', { ...valid, status: 'fine' }],
    ['пустая версия', { ...valid, version: '' }],
    ['gitCommit не hex', { ...valid, gitCommit: 'HEAD' }],
    ['publishing не boolean', { ...valid, publishing: 'no' }],
    ['неизвестный компонент', { ...valid, components: { gpu: { status: 'ok' } } }],
  ])('отклоняет: %s', (_name, payload) => {
    expect(HealthResponseSchema.safeParse(payload).success).toBe(false);
  });
});
