import { describe, expect, it } from 'vitest';
import { HealthResponseSchema } from './api.js';
import { parseRealtimeEnvelope } from './realtime.js';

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

  it('V3-12: принимает processRole и компонент workers { alive, busy, role }', () => {
    const parsed = HealthResponseSchema.parse({
      ...valid,
      processRole: 'main',
      components: { workers: { status: 'degraded', alive: 0, busy: 0, role: 'main' } },
    });
    expect(parsed.components.workers?.alive).toBe(0);
    expect(parsed.processRole).toBe('main');
  });

  it('V3-12: core.status с workers проходит строгую схему конверта', () => {
    const envelope = parseRealtimeEnvelope({
      type: 'core.status',
      ts: new Date().toISOString(),
      tenantId: 'owner',
      data: {
        status: 'degraded',
        processRole: 'main',
        components: { workers: { status: 'degraded', alive: 0, busy: 0, role: 'main' } },
      },
    });
    expect(envelope.type).toBe('core.status');
  });

  it.each([
    ['неизвестный статус', { ...valid, status: 'fine' }],
    ['пустая версия', { ...valid, version: '' }],
    ['gitCommit не hex', { ...valid, gitCommit: 'HEAD' }],
    ['publishing не boolean', { ...valid, publishing: 'no' }],
    ['неизвестный компонент', { ...valid, components: { gpu: { status: 'ok' } } }],
    ['неизвестная роль процесса', { ...valid, processRole: 'scheduler' }],
    [
      'workers без счётчиков',
      { ...valid, components: { workers: { status: 'ok', role: 'main' } } },
    ],
  ])('отклоняет: %s', (_name, payload) => {
    expect(HealthResponseSchema.safeParse(payload).success).toBe(false);
  });
});
