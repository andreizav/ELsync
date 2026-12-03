import { afterAll, describe, expect, it } from 'vitest';
import { QuickJsSandboxService } from './quickjs-sandbox.service.js';

describe('QuickJsSandboxService (V3-16)', () => {
  const sandbox = new QuickJsSandboxService({ threads: 2, killGraceMs: 250 });

  afterAll(async () => {
    await sandbox.onModuleDestroy();
  });

  it('выполняет функцию и тело скрипта над items, включая console, crypto.sha256, date.format и async', async () => {
    const res = await sandbox.run({
      code: `
        console.log('start', items.length);
        return items.map((item) => ({
          json: {
            upper: String(item.json.name ?? '').toUpperCase(),
            hash: crypto.sha256(String(item.json.name ?? '')),
            day: date.format('2026-12-03T10:20:30.000Z', 'YYYY-MM-DD'),
          },
        }));
      `,
      items: [{ json: { name: 'elsync' } }],
    });

    expect(res.ok).toBe(true);
    expect(res.logs).toEqual(['start 1']);
    expect(res.items?.[0]?.json).toMatchObject({
      upper: 'ELSYNC',
      day: '2026-12-03',
    });
    expect(res.items?.[0]?.json['hash']).toMatch(/^[0-9a-f]{64}$/);

    const arrow = await sandbox.run({
      code: `async (items) => items.map((i) => ({ json: { doubled: Number(i.json.n) * 2 } }))`,
      items: [{ json: { n: 21 } }],
    });
    expect(arrow.ok).toBe(true);
    expect(arrow.items).toEqual([{ json: { doubled: 42 } }]);
  });

  it('не имеет доступа к fs, process, env, require, fetch и host-секретам', async () => {
    const res = await sandbox.run({
      code: `
        return [{
          json: {
            processType: typeof process,
            requireType: typeof require,
            fetchType: typeof fetch,
            globalKeys: Object.keys(globalThis).filter((k) => ['fs', 'Bun', 'Deno', 'Buffer'].includes(k)),
          },
        }];
      `,
      items: [{ json: {} }],
    });
    expect(res.ok).toBe(true);
    expect(res.items).toEqual([
      {
        json: {
          processType: 'undefined',
          requireType: 'undefined',
          fetchType: 'undefined',
          globalKeys: [],
        },
      },
    ]);
  });

  it('while(true) → SANDBOX_TIMEOUT без зависания воркера и с рабочим последующим вызовом', async () => {
    const timedOut = await sandbox.run({
      code: 'while (true) {}',
      items: [{ json: {} }],
      timeoutMs: 80,
    });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error?.code).toBe('SANDBOX_TIMEOUT');

    // Пул остаётся живым после таймаута
    const next = await sandbox.run({
      code: 'return items.map((i) => ({ json: { ok: true, v: i.json.v } }));',
      items: [{ json: { v: 7 } }],
    });
    expect(next.ok).toBe(true);
    expect(next.items).toEqual([{ json: { ok: true, v: 7 } }]);
  });

  it('аллокация сверх лимита памяти → SANDBOX_OOM', async () => {
    const oom = await sandbox.run({
      code: `
        const chunks = [];
        while (true) {
          chunks.push(new Array(200000).fill('x'.repeat(32)));
        }
      `,
      items: [{ json: {} }],
      memoryMb: 16,
      timeoutMs: 5000,
    });
    expect(oom.ok).toBe(false);
    expect(oom.error?.code).toBe('SANDBOX_OOM');
  });

  it('некорректный вывод → SANDBOX_INVALID_OUTPUT; исключение → SANDBOX_RUNTIME_ERROR с номером строки', async () => {
    const invalid = await sandbox.run({
      code: 'return 123;',
      items: [{ json: {} }],
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.error?.code).toBe('SANDBOX_INVALID_OUTPUT');

    const runtimeErr = await sandbox.run({
      code: 'const x = 1;\nconst y = 2;\nthrow new Error("boom-line-3");',
      items: [{ json: {} }],
    });
    expect(runtimeErr.ok).toBe(false);
    expect(runtimeErr.error?.code).toBe('SANDBOX_RUNTIME_ERROR');
    expect(runtimeErr.error?.message).toContain('boom-line-3');
    expect(runtimeErr.error?.line).toBe(3);
  });

  it('вычисляет выражения {{ $json.field }} через evaluateExpression', async () => {
    const text = await sandbox.evaluateExpression('Файл {{ $json.name }} ({{ $json.count * 2 }})', {
      name: 'photo.jpg',
      count: 3,
    });
    expect(text).toBe('Файл photo.jpg (6)');

    const pure = await sandbox.evaluateExpression('{{ $json.count > 2 }}', { count: 3 });
    expect(pure).toBe(true);
  });
});
