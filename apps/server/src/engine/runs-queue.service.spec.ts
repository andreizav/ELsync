import { describe, expect, it, vi } from 'vitest';
import {
  LEGACY_RUNS_QUEUE_NAME,
  RUNS_QUEUE_NAME,
  closeWorkerGracefully,
  runActiveKey,
} from './runs-queue.service.js';

describe('Queue Mode: очередь workflow_runs (V3-12)', () => {
  it('очередь переименована runs → workflow_runs', () => {
    expect(RUNS_QUEUE_NAME).toBe('workflow_runs');
    expect(LEGACY_RUNS_QUEUE_NAME).toBe('runs');
    expect(runActiveKey('elsync', 'r1')).toBe('elsync:run-active:r1');
  });

  it('graceful: дожидается активных задач, если они укладываются в окно', async () => {
    const close = vi.fn(async (force?: boolean) => {
      if (!force) await new Promise((r) => setTimeout(r, 5));
    });
    await expect(closeWorkerGracefully({ close }, 1_000)).resolves.toBe('graceful');
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith();
  });

  it('по истечении окна — принудительное закрытие (недоделанное вернёт RunRecovery)', async () => {
    const close = vi.fn((force?: boolean) =>
      force ? Promise.resolve() : new Promise<void>(() => undefined),
    );
    await expect(closeWorkerGracefully({ close }, 10)).resolves.toBe('forced');
    expect(close).toHaveBeenLastCalledWith(true);
  });
});
