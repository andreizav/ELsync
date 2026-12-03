import { describe, expect, it } from 'vitest';
import {
  CodeQuickJsConfigSchema,
  SANDBOX_DEFAULT_MEMORY_MB,
  SANDBOX_DEFAULT_TIMEOUT_MS,
  SANDBOX_MAX_MEMORY_MB,
  SANDBOX_MAX_TIMEOUT_MS,
  SandboxEvalRequestSchema,
  SandboxEvalResponseSchema,
} from './sandbox.js';

describe('sandbox.ts (V3-16)', () => {
  it('CodeQuickJsConfigSchema выставляет дефолты и не пропускает лимиты сверх максимума', () => {
    const cfg = CodeQuickJsConfigSchema.parse({});
    expect(cfg.timeoutMs).toBe(SANDBOX_DEFAULT_TIMEOUT_MS);
    expect(cfg.memoryMb).toBe(SANDBOX_DEFAULT_MEMORY_MB);
    expect(cfg.code).toContain('items');

    expect(
      CodeQuickJsConfigSchema.safeParse({
        code: 'return items;',
        timeoutMs: SANDBOX_MAX_TIMEOUT_MS + 1,
      }).success,
    ).toBe(false);
    expect(
      CodeQuickJsConfigSchema.safeParse({
        code: 'return items;',
        memoryMb: SANDBOX_MAX_MEMORY_MB + 1,
      }).success,
    ).toBe(false);
  });

  it('SandboxEvalRequestSchema и SandboxEvalResponseSchema валидируют формат', () => {
    const req = SandboxEvalRequestSchema.parse({ code: 'return items;' });
    expect(req.items).toEqual([{ json: {} }]);

    const okRes = SandboxEvalResponseSchema.parse({
      ok: true,
      items: [{ json: { ok: 1 } }],
      logs: ['hello'],
      durationMs: 12,
    });
    expect(okRes.ok).toBe(true);

    const errRes = SandboxEvalResponseSchema.parse({
      ok: false,
      error: { code: 'SANDBOX_TIMEOUT', message: 'Превышен таймаут', line: 3 },
      logs: [],
      durationMs: 150,
    });
    expect(errRes.error?.code).toBe('SANDBOX_TIMEOUT');
  });
});
