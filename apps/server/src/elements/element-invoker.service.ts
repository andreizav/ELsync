import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  PipelineDataPayloadSchema,
  elementExposure,
  type ElementInvokeRequest,
  type ElementInvokeResponse,
  type OriginContext,
  type PipelineDataPayload,
} from '@elsync/shared';
import type { RequestOrigin } from '../auth/auth.types.js';
import { AuditService } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_SERVER_DEVICE_ID } from '../database/seed-database.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { ArtifactsService } from './artifacts.service.js';
import type {
  ElementContext,
  ElementInvocation,
  LlmCompleteRequest,
  LlmCompleteResult,
  LlmGateway,
  ManipulatorHandler,
  ScopedLogger,
} from './element-handler.js';
import { ElementRegistry } from './element-registry.service.js';
import {
  PipelineManipulatorAdapter,
  type UnifiedManipulatorHandler,
} from './pipeline-manipulator.adapter.js';

export const LLM_GATEWAY = Symbol('LLM_GATEWAY');

/**
 * Единый токен-учитывающий адаптер `LlmGateway` для элементов (§3.2, §11.1).
 * В T04 реальный провайдерский шлюз (T08a) ещё не реализован и инжектируется опционально
 * через `LLM_GATEWAY`; любой вызов фиксируется в `token_usage` с `runId` (в т.ч. `invocationId`).
 */
export function createScopedLlmGateway(options: {
  prisma: PrismaService;
  tenantId: string;
  runId: string;
  routineId?: string;
  nodeKey: string;
  delegate?: LlmGateway;
}): LlmGateway {
  return {
    async complete(request: LlmCompleteRequest): Promise<LlmCompleteResult> {
      if (!options.delegate) {
        throw new ElsyncError(
          'LLM_GATEWAY_NOT_CONFIGURED',
          'LlmGateway ещё не настроен (реализуется в T08a)',
          { purpose: request.purpose },
          { status: 503 },
        );
      }
      const result = await options.delegate.complete({
        ...request,
        tenantId: request.tenantId ?? options.tenantId,
        routineId: request.routineId ?? options.routineId,
        runId: request.runId ?? options.runId,
        nodeId: request.nodeId ?? options.nodeKey,
      });
      if (!result.tokenUsageId) {
        await options.prisma.tokenUsage.create({
          data: {
            tenantId: options.tenantId,
            provider: result.provider,
            modelId: result.modelId,
            source: 'api',
            workflowId: request.routineId ?? options.routineId ?? null,
            workflowRunId: request.runId ?? options.runId,
            nodeKey: request.nodeId ?? options.nodeKey,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            cacheReadTokens: result.usage.cacheReadTokens,
            cacheWriteTokens: result.usage.cacheWriteTokens,
            costUsd: result.costUsd ?? null,
            costSource: result.costSource ?? 'unknown',
          },
        });
      }
      return result;
    },
  };
}

export function createScopedLogger(logger: Logger, prefix: string): ScopedLogger {
  return {
    debug: (message, meta) => logger.debug({ msg: `${prefix} ${message}`, ...meta }),
    info: (message, meta) => logger.log({ msg: `${prefix} ${message}`, ...meta }),
    warn: (message, meta) => logger.warn({ msg: `${prefix} ${message}`, ...meta }),
    error: (message, meta) => logger.error({ msg: `${prefix} ${message}`, ...meta }),
  };
}

/**
 * Автономный вызов манипулятора вне графа (`POST /elements/:key/invoke` и MCP, §3.2.1).
 * Оборачивает вход в `PipelineDataPayload`, пробрасывает `SecretsService`, `ArtifactsService`,
 * `LlmGateway` с записью `TokenUsage` на `invocationId` и валидирует результат.
 */
@Injectable()
export class ElementInvoker {
  private readonly logger = new Logger(ElementInvoker.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ElementRegistry,
    private readonly secrets: SecretsService,
    private readonly artifacts: ArtifactsService,
    private readonly audit: AuditService,
    @Optional() @Inject(LLM_GATEWAY) private readonly llmDelegate?: LlmGateway,
  ) {}

  async invoke(
    origin: RequestOrigin,
    key: string,
    request: ElementInvokeRequest,
    invocation: Exclude<ElementInvocation, 'graph'> = 'api',
  ): Promise<ElementInvokeResponse> {
    const started = Date.now();
    const item = await this.registry.findLatestVersion(origin.tenantId, key, request.version);
    const { manifest } = item;

    const exposure = elementExposure(manifest);
    if (manifest.kind !== 'MANIPULATOR' || !exposure[invocation]) {
      throw new ElsyncError(
        'ELEMENT_INVOKE_FORBIDDEN',
        `Элемент ${manifest.key}@${manifest.version} недоступен для вызова через ${invocation}`,
        { key: manifest.key, kind: manifest.kind, exposure },
        { status: 403 },
      );
    }

    const callerScopes = (origin as { scopes?: string[] }).scopes;
    if (exposure.scopes && exposure.scopes.length > 0 && callerScopes) {
      const allowed = exposure.scopes.every(
        (s) => callerScopes.includes(s) || callerScopes.includes('*'),
      );
      if (!allowed) {
        throw new ElsyncError(
          'ELEMENT_INVOKE_FORBIDDEN',
          `Недостаточно прав (scopes) для вызова ${manifest.key}@${manifest.version}`,
          { required: exposure.scopes, actual: callerScopes },
          { status: 403 },
        );
      }
    }

    const handler = this.registry.getHandler(manifest.key, manifest.version) as
      ManipulatorHandler | undefined;
    if (!handler) {
      throw new ElsyncError(
        'ELEMENT_HANDLER_MISSING',
        `Обработчик элемента ${manifest.key}@${manifest.version} не подключён`,
        { key: manifest.key, version: manifest.version },
        { status: 500 },
      );
    }

    const config = this.registry.validateConfig(manifest, request.config, 'ELEMENT_CONFIG_INVALID');

    if (!manifest.inputKinds.includes(request.input.kind)) {
      throw new ElsyncError(
        'ELEMENT_INPUT_INVALID',
        `Элемент ${manifest.key} не принимает payload вида ${request.input.kind}`,
        { allowed: manifest.inputKinds, actual: request.input.kind },
        { status: 400 },
      );
    }
    if (manifest.inputSchema) {
      this.registry.validateJsonSchema(
        manifest.inputSchema,
        request.input,
        'ELEMENT_INPUT_INVALID',
        `Вход элемента ${manifest.key} не соответствует inputSchema`,
      );
    }
    if (request.input.files) {
      for (const file of request.input.files) {
        await this.artifacts.assertReadable(file);
      }
    }

    const invocationId = randomUUID();
    const payloadId = randomUUID();
    const invokeOrigin: OriginContext = {
      tenantId: origin.tenantId,
      namespace: `element:${manifest.key}`,
      runId: invocationId,
      sourceType: invocation,
      triggeredAt: new Date().toISOString(),
      deviceId: origin.deviceId ?? LOCAL_SERVER_DEVICE_ID,
      ...(origin.accountId !== undefined && { accountId: origin.accountId }),
      userId: origin.userId,
    };

    const inputPayloadParsed = PipelineDataPayloadSchema.safeParse({
      payloadId,
      origin: invokeOrigin,
      kind: request.input.kind,
      itemKey: `invoke:${invocationId}`,
      ...(request.input.data !== undefined && { data: request.input.data }),
      ...(request.input.files !== undefined && { files: request.input.files }),
      meta: request.input.meta ?? {},
      lineage: [],
      producedBy: {
        nodeId: invocationId,
        elementKey: manifest.key,
        elementVersion: manifest.version,
      },
      createdAt: new Date().toISOString(),
    });
    if (!inputPayloadParsed.success) {
      throw new ElsyncError(
        'ELEMENT_INPUT_INVALID',
        'Некорректный входной PipelineDataPayload',
        { issues: inputPayloadParsed.error.issues.map((i) => i.message) },
        { status: 400 },
      );
    }

    const ac = new AbortController();
    const ctx: ElementContext = {
      origin: invokeOrigin,
      invocation,
      node: {
        id: invocationId,
        config,
        contextMode: 'result_only',
        preserveIncomingKind: false,
      },
      secrets: {
        get: (ref: string) => {
          const secretId = ref.startsWith('secret://') ? ref.slice('secret://'.length) : ref;
          return this.secrets.reveal(origin.tenantId, secretId);
        },
      },
      artifacts: {
        write: (name, data, mime) =>
          this.artifacts.write(invocationId, randomUUID(), name, data, mime),
        read: (ref) => this.artifacts.read(ref),
      },
      ledger: {
        expectWrite: async () => {},
      },
      llm: createScopedLlmGateway({
        prisma: this.prisma,
        tenantId: origin.tenantId,
        runId: invocationId,
        nodeKey: invocationId,
        delegate: this.llmDelegate,
      }),
      progress: () => {},
      log: createScopedLogger(this.logger, `[invoke:${manifest.key}]`),
      signal: ac.signal,
    };

    const adapter = PipelineManipulatorAdapter.wrap(manifest, handler as UnifiedManipulatorHandler);
    const raw = await adapter.process({ current: inputPayloadParsed.data }, ctx);
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length === 0) {
      throw new ElsyncError(
        'ELEMENT_OUTPUT_INVALID',
        `Манипулятор ${manifest.key} не вернул ни одного payload`,
        undefined,
        { status: 500 },
      );
    }

    const outputs: PipelineDataPayload[] = list.map((out) => {
      const valid = PipelineDataPayloadSchema.parse(out);
      if (!manifest.outputKinds.includes(valid.kind)) {
        throw new ElsyncError(
          'ELEMENT_OUTPUT_INVALID',
          `Манипулятор ${manifest.key} вернул недопустимый вид ${valid.kind}`,
          { allowed: manifest.outputKinds, actual: valid.kind },
          { status: 500 },
        );
      }
      if (manifest.outputSchema) {
        this.registry.validateJsonSchema(
          manifest.outputSchema,
          valid.data,
          'ELEMENT_OUTPUT_INVALID',
          `Выход элемента ${manifest.key} не соответствует outputSchema`,
        );
      }
      return valid;
    });

    const durationMs = Math.max(0, Date.now() - started);
    await this.audit.record({
      tenantId: origin.tenantId,
      actor: { userId: origin.userId },
      action: 'element.invoke',
      target: `element:${manifest.key}@${manifest.version}`,
      details: { invocationId, invocation, durationMs, outputCount: outputs.length },
    });

    return {
      invocationId,
      element: { key: manifest.key, version: manifest.version },
      outputs,
      durationMs,
    };
  }
}
