import type { INodeExecutionData } from '@elsync/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ElsyncError } from '../../../common/elsync-error.js';
import { QuickJsSandboxService } from '../../../sandbox/quickjs-sandbox.service.js';
import type { ElementContext } from '../../node-handler.js';
import { createCodeQuickJsHandler } from './handler.js';

function fakeCtx(config: unknown): ElementContext {
  return {
    origin: {
      tenantId: 'owner',
      namespace: 'default',
      runId: '01937a5e-0001-7000-8000-000000000001',
      sourceType: 'manual',
      triggeredAt: '2026-12-03T10:00:00.000Z',
    },
    invocation: 'graph',
    node: {
      id: 'node-quickjs-1',
      config,
      contextMode: 'result_only',
      preserveIncomingKind: false,
    },
    secrets: { get: vi.fn() },
    artifacts: { write: vi.fn(), read: vi.fn() },
    ledger: { expectWrite: vi.fn() },
    llm: { complete: vi.fn() },
    progress: vi.fn(),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    signal: new AbortController().signal,
  };
}

describe('code.quickjs.action (V3-16)', () => {
  const sandbox = new QuickJsSandboxService({ threads: 1, killGraceMs: 250 });
  const handler = createCodeQuickJsHandler(sandbox);

  afterAll(async () => {
    await sandbox.onModuleDestroy();
  });

  it('трансформирует items[].json в песочнице, сохраняя rootItemId и pairedItem', async () => {
    const inputItem: INodeExecutionData = {
      json: { price: 100, qty: 3 },
      binary: {
        file: {
          uri: 'file:///srv/elsync/artifacts/owner/a.bin',
          mimeType: 'application/octet-stream',
          fileName: 'a.bin',
          sizeBytes: 12,
          sha256: 'a'.repeat(64),
        },
      },
      meta: {
        itemId: 'item-1',
        itemKey: 'order-1',
        rootItemId: 'root-1',
        kind: 'json',
        origin: {
          tenantId: 'owner',
          namespace: 'default',
          workflowRunId: '01937a5e-0001-7000-8000-000000000001',
          triggerType: 'manual',
          triggeredAt: '2026-12-03T10:00:00.000Z',
        },
        lineage: ['root-0'],
        producedBy: { nodeId: 'src-1', nodeKey: 'webhook.http.trigger', nodeVersion: '1.0.0' },
      },
    };

    const [out] = await handler.execute(
      [[inputItem]],
      fakeCtx({
        code: 'return items.map((i) => ({ json: { total: i.json.price * i.json.qty, hasBinary: "binary" in i } }));',
      }),
    );

    expect(out).toHaveLength(1);
    expect(out?.[0]?.json).toEqual({ total: 300, hasBinary: false });
    expect(out?.[0]?.pairedItem).toEqual({ item: 0, input: 0 });
    expect(out?.[0]?.meta?.rootItemId).toBe('root-1');
    expect(out?.[0]?.meta?.lineage).toEqual(['root-0', 'item-1']);
  });

  it('таймаут/ошибка песочницы пробрасывается как ElsyncError для Alert & Resume', async () => {
    await expect(
      handler.execute([[{ json: {} }]], fakeCtx({ code: 'while (true) {}', timeoutMs: 80 })),
    ).rejects.toMatchObject({
      code: 'SANDBOX_TIMEOUT',
    } satisfies Partial<ElsyncError>);
  });
});
