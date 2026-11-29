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
import type { SecretValue } from '../secrets/secret-value.js';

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

/** Запрос к `LlmGateway.complete` (§11.1); маршрутизация — по `ModelProfile(purpose)`. */
export interface LlmCompleteRequest {
  tenantId?: string;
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
  tokenUsageId?: string;
  costUsd?: number | null;
  costSource?: string;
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

/**
 * Режим вызова элемента (§3.2.1). Манипулятор пишется один раз и работает во всех трёх режимах:
 * `graph` — узел рутины (`RunExecutor`), `api` — `POST /elements/:key/invoke`, `mcp` — инструмент
 * `element__<key>` или `elsync-mcp --element <key>`. Вне графа нет рутины и состояния узла, поэтому
 * манипулятор не опирается на `node.routineId`, а `ledger` там — no-op.
 */
export type ElementInvocation = 'graph' | 'api' | 'mcp';

export interface ElementContext {
  origin: OriginContext;
  invocation: ElementInvocation;
  node: {
    /** nodeKey (≡ GraphNode.id); вне графа — id вызова (`invocationId`). */
    id: string;
    /** Только `invocation = 'graph'`. */
    routineId?: string;
    config: unknown;
    contextMode: ContextMode;
    preserveIncomingKind: boolean;
  };
  /** Только серверная сторона; `SecretValue` не сериализуется и не попадает в логи (§13.2). */
  secrets: { get(ref: string): Promise<SecretValue> };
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

/**
 * Квитанция приёмника (§5.4, U03): что именно лежит в месте назначения. `verified = true` —
 * приёмник перечитал копию (Drive `sha256Checksum` / скачивание, локально — повторное чтение)
 * и её SHA-256 совпал с записанными байтами. Без квитанции `MOVE_TO_CLOUD` не удаляет оригинал.
 */
export interface TransferReceipt {
  ref: string;
  sha256: string;
  verified: boolean;
}

export interface ReceiverDeliveryResult {
  deliveredRef?: string;
  meta?: Record<string, string>;
  receipt?: TransferReceipt;
}

export interface ReceiverHandler {
  deliver(input: NodeInput, ctx: ElementContext): Promise<ReceiverDeliveryResult>;
}
