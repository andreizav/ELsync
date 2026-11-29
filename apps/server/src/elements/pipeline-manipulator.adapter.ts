import { randomUUID } from 'node:crypto';
import {
  PipelineDataPayloadSchema,
  type ElementInvokeInput,
  type ElementManifest,
  type FileRef,
  type NodeInput,
  type PayloadKind,
  type PayloadMeta,
  type PipelineDataPayload,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import type { ElementContext, ManipulatorHandler } from './element-handler.js';

export interface UnifiedManipulatorExecuteInput<TData = unknown> {
  kind: PayloadKind;
  data?: TData;
  files?: FileRef[];
  meta?: PayloadMeta;
}

export interface UnifiedManipulatorExecuteOutput<TData = unknown> {
  kind?: PayloadKind;
  data?: TData;
  files?: FileRef[];
  meta?: PayloadMeta;
}

export type UnifiedManipulatorFn = (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  input: UnifiedManipulatorExecuteInput<any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  config: any,
  ctx: ElementContext,
) => Promise<
  UnifiedManipulatorExecuteOutput | PipelineDataPayload | PipelineDataPayload[] | unknown
>;

export interface UnifiedManipulatorHandler {
  execute?: UnifiedManipulatorFn;
  process?: (
    input: NodeInput,
    ctx: ElementContext,
  ) => Promise<PipelineDataPayload | PipelineDataPayload[]>;
}

/**
 * Адаптер манипулятора («Одно ядро — тонкие адаптеры», §1.11, T04/U01).
 *
 * Обеспечивает выполнение манипулятора:
 * 1. В пайплайне графа (`process(nodeInput, ctx)` ↔ `PipelineDataPayload`).
 * 2. В REST API (`POST /elements/:key/invoke`) и MCP (`element__<key>`).
 * 3. Строгую изоляцию: манипулятор не зависит от `routineId` и `ElementState`.
 */
export class PipelineManipulatorAdapter implements ManipulatorHandler {
  constructor(
    readonly manifest: Pick<ElementManifest, 'key' | 'version' | 'outputKinds'>,
    private readonly implementation: UnifiedManipulatorHandler | UnifiedManipulatorFn,
  ) {}

  static wrap(
    manifest: Pick<ElementManifest, 'key' | 'version' | 'outputKinds'>,
    handler: UnifiedManipulatorHandler | UnifiedManipulatorFn,
  ): PipelineManipulatorAdapter {
    if (handler instanceof PipelineManipulatorAdapter) {
      return handler;
    }
    return new PipelineManipulatorAdapter(manifest, handler);
  }

  async process(
    input: NodeInput,
    ctx: ElementContext,
  ): Promise<PipelineDataPayload | PipelineDataPayload[]> {
    const isolatedCtx = this.isolateContext(ctx);

    if (
      typeof this.implementation === 'object' &&
      typeof this.implementation.process === 'function'
    ) {
      return this.implementation.process(input, isolatedCtx);
    }

    const executeFn: UnifiedManipulatorFn | undefined =
      typeof this.implementation === 'function' ? this.implementation : this.implementation.execute;

    if (!executeFn) {
      throw new ElsyncError(
        'ELEMENT_HANDLER_INVALID',
        `Манипулятор ${this.manifest.key}@${this.manifest.version} не реализует execute или process`,
      );
    }

    const current = input.current;
    const executeInput: UnifiedManipulatorExecuteInput = {
      kind: current.kind,
      ...(current.data !== undefined && { data: current.data }),
      ...(current.files !== undefined && { files: current.files }),
      ...(current.meta !== undefined && { meta: current.meta }),
    };

    const rawOutput = await executeFn(executeInput, ctx.node.config, isolatedCtx);

    if (this.isPipelineDataPayload(rawOutput)) {
      return this.ensureLineage(rawOutput, current);
    }

    if (Array.isArray(rawOutput) && rawOutput.every((p) => this.isPipelineDataPayload(p))) {
      return (rawOutput as PipelineDataPayload[]).map((p) => this.ensureLineage(p, current));
    }

    const outputObj = (rawOutput ?? {}) as UnifiedManipulatorExecuteOutput;
    const outputKind = outputObj.kind ?? this.manifest.outputKinds[0] ?? current.kind;

    const payloadId = randomUUID();
    const resultPayload: PipelineDataPayload = PipelineDataPayloadSchema.parse({
      payloadId,
      origin: ctx.origin,
      kind: outputKind,
      itemKey: current.itemKey,
      ...(outputObj.data !== undefined && { data: outputObj.data }),
      ...(outputObj.files !== undefined && { files: outputObj.files }),
      meta: {
        ...current.meta,
        ...(outputObj.meta ?? {}),
      },
      lineage: current.lineage.includes(current.payloadId)
        ? current.lineage
        : [...current.lineage, current.payloadId],
      producedBy: {
        nodeId: ctx.node.id,
        elementKey: this.manifest.key,
        elementVersion: this.manifest.version,
      },
      createdAt: new Date().toISOString(),
    });

    return resultPayload;
  }

  async execute(
    input: ElementInvokeInput | UnifiedManipulatorExecuteInput,
    config: unknown,
    ctx: ElementContext,
  ): Promise<unknown> {
    const isolatedCtx = this.isolateContext(ctx);

    if (typeof this.implementation === 'function') {
      return this.implementation(input, config, isolatedCtx);
    }

    if (typeof this.implementation.execute === 'function') {
      return this.implementation.execute(input, config, isolatedCtx);
    }

    if (typeof this.implementation.process === 'function') {
      const syntheticPayload: PipelineDataPayload = {
        payloadId: randomUUID(),
        origin: ctx.origin,
        kind: input.kind,
        itemKey: `exec:${randomUUID()}`,
        ...(input.data !== undefined && { data: input.data }),
        ...(input.files !== undefined && { files: input.files }),
        meta: input.meta ?? {},
        lineage: [],
        producedBy: {
          nodeId: ctx.node.id,
          elementKey: this.manifest.key,
          elementVersion: this.manifest.version,
        },
        createdAt: new Date().toISOString(),
      };

      const nodeInput: NodeInput = {
        current: syntheticPayload,
        history: [syntheticPayload],
      };

      const result = await this.implementation.process(nodeInput, isolatedCtx);
      const list = Array.isArray(result) ? result : [result];
      const first = list[0];
      return first?.data !== undefined ? first.data : first;
    }

    throw new ElsyncError(
      'ELEMENT_HANDLER_INVALID',
      `Манипулятор ${this.manifest.key}@${this.manifest.version} не реализует execute или process`,
    );
  }

  private isolateContext(ctx: ElementContext): ElementContext {
    // В соответствии с §1.11 манипулятор не имеет доступа к routineId и изолирован от других узлов
    return {
      ...ctx,
      node: {
        ...ctx.node,
        routineId: undefined,
      },
    };
  }

  private isPipelineDataPayload(value: unknown): value is PipelineDataPayload {
    if (!value || typeof value !== 'object') return false;
    const v = value as Record<string, unknown>;
    return (
      typeof v.payloadId === 'string' &&
      typeof v.kind === 'string' &&
      typeof v.itemKey === 'string' &&
      Array.isArray(v.lineage) &&
      typeof v.producedBy === 'object' &&
      v.producedBy !== null
    );
  }

  private ensureLineage(
    output: PipelineDataPayload,
    current: PipelineDataPayload,
  ): PipelineDataPayload {
    if (output.lineage.includes(current.payloadId)) {
      return output;
    }
    return {
      ...output,
      lineage: [...output.lineage, current.payloadId],
    };
  }
}
