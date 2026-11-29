import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { NodeInput, OriginContext, PipelineDataPayload } from '@elsync/shared';
import { PipelineManipulatorAdapter } from './pipeline-manipulator.adapter.js';
import type { ElementContext } from './element-handler.js';

describe('PipelineManipulatorAdapter (§1.11, U01)', () => {
  const origin: OriginContext = {
    tenantId: 'local',
    namespace: 'test',
    runId: '00000000-0000-4000-8000-000000000002',
    sourceType: 'manual',
    triggeredAt: new Date().toISOString(),
    deviceId: '00000000-0000-4000-8000-000000000005',
  };

  const createDummyCtx = (routineId?: string): ElementContext => ({
    origin,
    invocation: 'graph',
    node: {
      id: '00000000-0000-4000-8000-000000000003',
      routineId,
      config: { multiplier: 2 },
      contextMode: 'result_only',
      preserveIncomingKind: false,
    },
    secrets: { get: async () => '' as never },
    artifacts: {
      write: async () => ({
        name: 'a',
        uri: 'file:///tmp/a',
        sizeBytes: 0,
        mime: 'text/plain',
        sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      }),
      read: () => null as never,
    },
    ledger: { expectWrite: async () => {} },
    llm: { complete: async () => ({}) as never },
    progress: () => {},
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    signal: new AbortController().signal,
  });

  const dummyInputPayload: PipelineDataPayload = {
    payloadId: '00000000-0000-4000-8000-000000000001',
    origin,
    kind: 'json',
    itemKey: 'item-1',
    data: { count: 5 },
    meta: {},
    lineage: [],
    producedBy: {
      nodeId: '00000000-0000-4000-8000-000000000004',
      elementKey: 'dummy.source',
      elementVersion: '1.0.0',
    },
    createdAt: new Date().toISOString(),
  };

  const dummyNodeInput: NodeInput = {
    current: dummyInputPayload,
    history: [dummyInputPayload],
  };

  it('оборачивает чистую функцию execute() и формирует корректный PipelineDataPayload в графе', async () => {
    let capturedCtx: ElementContext | undefined;

    const adapter = new PipelineManipulatorAdapter(
      { key: 'math.multiply', version: '1.0.0', outputKinds: ['json'] },
      async (input, config: { multiplier?: number }, ctx) => {
        capturedCtx = ctx;
        const count = ((input.data as { count: number })?.count ?? 0) * (config.multiplier ?? 1);
        return { data: { count } };
      },
    );

    const ctx = createDummyCtx('routine-42');
    const result = await adapter.process(dummyNodeInput, ctx);

    expect(Array.isArray(result)).toBe(false);
    const output = result as PipelineDataPayload;

    expect(output.kind).toBe('json');
    expect(output.itemKey).toBe('item-1');
    expect(output.data).toEqual({ count: 10 });
    expect(output.lineage).toEqual(['00000000-0000-4000-8000-000000000001']);
    expect(output.producedBy).toEqual({
      nodeId: '00000000-0000-4000-8000-000000000003',
      elementKey: 'math.multiply',
      elementVersion: '1.0.0',
    });

    // Проверка изоляции (§1.11): внутри манипулятора routineId скрыт
    expect(capturedCtx).toBeDefined();
    expect(capturedCtx?.node.routineId).toBeUndefined();
  });

  it('сохраняет обратную совместимость с объектами обработчиков с методом process()', async () => {
    const legacyHandler = {
      async process(input: NodeInput, ctx: ElementContext): Promise<PipelineDataPayload> {
        return {
          payloadId: randomUUID(),
          origin: ctx.origin,
          kind: 'text',
          itemKey: input.current.itemKey,
          data: 'legacy processed',
          meta: {},
          lineage: [...input.current.lineage, input.current.payloadId],
          producedBy: {
            nodeId: ctx.node.id,
            elementKey: 'legacy.element',
            elementVersion: '1.0.0',
          },
          createdAt: new Date().toISOString(),
        };
      },
    };

    const adapter = PipelineManipulatorAdapter.wrap(
      { key: 'legacy.element', version: '1.0.0', outputKinds: ['text'] },
      legacyHandler,
    );

    const ctx = createDummyCtx('routine-42');
    const result = await adapter.process(dummyNodeInput, ctx);
    const output = result as PipelineDataPayload;

    expect(output.data).toBe('legacy processed');
    expect(output.lineage).toEqual(['00000000-0000-4000-8000-000000000001']);
  });

  it('execute() успешно выполняет вызовы API/MCP как для execute-, так и для process-манипуляторов', async () => {
    const adapterWithExecute = new PipelineManipulatorAdapter(
      { key: 'calc', version: '1.0.0', outputKinds: ['json'] },
      async (input, config: { factor?: number }) => {
        return { data: ((input.data as number) ?? 0) + (config.factor ?? 10) };
      },
    );

    const res = await adapterWithExecute.execute(
      { kind: 'json', data: 5 },
      { factor: 20 },
      createDummyCtx(),
    );
    expect(res).toEqual({ data: 25 });
  });

  it('выбрасывает ошибку ELEMENT_HANDLER_INVALID, если нет ни execute, ни process', async () => {
    const brokenAdapter = new PipelineManipulatorAdapter(
      { key: 'broken', version: '1.0.0', outputKinds: ['text'] },
      {} as never,
    );

    await expect(brokenAdapter.process(dummyNodeInput, createDummyCtx())).rejects.toThrow(
      /не реализует execute или process/,
    );
  });
});
