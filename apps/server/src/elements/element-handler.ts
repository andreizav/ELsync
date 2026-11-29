import type {
  ContextMode,
  FileRef,
  JsonSchema,
  ModelPurpose,
  NodeInput,
  OriginContext,
  PipelineDataPayload,
  ProviderType,
} from '@elsync/shared';

/**
 * Рантайм-контракт обработчиков элементов (§3.2). Живёт в сервере, а не в `@elsync/shared`:
 * он опирается на Node (Buffer, потоки, AbortSignal), а shared — общий с браузером.
 * Данные, которыми обмениваются узлы, — только `PipelineDataPayload` из shared.
 */

export interface ScopedLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Запрос к `LlmGateway.complete` (§11.1); маршрутизация — по `ModelProfile(purpose)`. Реализация — T08a. */
export interface LlmCompleteRequest {
  purpose: ModelPurpose;
  messages: LlmMessage[];
  /** JSON Schema ответа (Structured Outputs). */
  schema?: JsonSchema;
  routineId?: string;
  runId?: string;
  nodeId?: string;
}

export interface LlmCompleteResult {
  provider: ProviderType;
  modelId: string;
  text: string;
  /** Разобранный ответ, если передана `schema`. */
  data?: unknown;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
}

/** Единая точка вызова моделей с учётом токенов (§11.1). */
export interface LlmGateway {
  complete(request: LlmCompleteRequest): Promise<LlmCompleteResult>;
}

export interface ElementContext {
  origin: OriginContext;
  node: {
    /** nodeKey (≡ GraphNode.id) */
    id: string;
    routineId: string;
    config: unknown;
    contextMode: ContextMode;
    preserveIncomingKind: boolean;
  };
  /** Только серверная сторона; значение не логируется. */
  secrets: { get(ref: string): Promise<string> };
  artifacts: {
    write(name: string, data: Buffer | NodeJS.ReadableStream, mime: string): Promise<FileRef>;
    read(ref: FileRef): NodeJS.ReadableStream;
  };
  /** Анти-петля (§5.2). */
  ledger: { expectWrite(absPathOrRemoteId: string, sha256: string): Promise<void> };
  llm: LlmGateway;
  progress(delta: { done?: number; failed?: number; total?: number }): void;
  log: ScopedLogger;
  signal: AbortSignal;
}

export interface SourceHandler {
  /** Полный проход (ручной/cron). */
  enumerate(ctx: ElementContext): AsyncIterable<PipelineDataPayload>;
  /** Реактивный режим; возвращает функцию остановки. */
  watch?(
    ctx: ElementContext,
    emit: (payload: PipelineDataPayload) => void,
  ): Promise<() => Promise<void>>;
  /** Для «0 / 100» до старта. */
  countHint?(ctx: ElementContext): Promise<number | undefined>;
}

export interface ManipulatorHandler {
  process(
    input: NodeInput,
    ctx: ElementContext,
  ): Promise<PipelineDataPayload | PipelineDataPayload[]>;
}

export interface ReceiverHandler {
  deliver(
    input: NodeInput,
    ctx: ElementContext,
  ): Promise<{ deliveredRef?: string; meta?: Record<string, string> }>;
}
