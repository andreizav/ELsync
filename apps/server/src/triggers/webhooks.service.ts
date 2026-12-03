import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  WEBHOOK_IDEMPOTENCY_HEADER,
  WEBHOOK_ON_FINISH_TIMEOUT_MS,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TOKEN_HEADER,
  webhookUrl,
  type IBinaryFileRef,
  type RunStatus,
  type WebhookTokenResponse,
  type WebhookTriggerInfo,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { LOCAL_TENANT_ID } from '../database/seed-database.js';
import { ArtifactsService } from '../nodes/artifacts.service.js';
import { RedisService } from '../redis/redis.service.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { wrapExternalData } from '../security/external-data.js';
import { EventRunService, type EventRunResult } from './event-run.service.js';

/** Тело до этого размера кладётся в `item.json.body`; больше — артефактом `binary.body`. */
export const WEBHOOK_INLINE_BODY_BYTES = 128 * 1024;
/** Сколько символов тела попадает в `item.json.text` (обёртка внешних данных для LLM). */
const WEBHOOK_TEXT_MAX_CHARS = 32_000;
/** Запросов в минуту на один TRIGGER-узел (`ELSYNC_WEBHOOK_RATE_LIMIT`). */
const DEFAULT_RATE_LIMIT_PER_MIN = 60;
const ON_FINISH_POLL_MS = 200;
/** Заголовки запроса, которые видны узлам (остальное — не сохраняется). */
const FORWARDED_HEADERS = ['content-type', 'user-agent', WEBHOOK_IDEMPOTENCY_HEADER] as const;
/** Статусы, после которых запуск сам не продвинется (итог для `respond: on_finish`). */
const SETTLED: ReadonlySet<RunStatus> = new Set([
  'SUCCEEDED',
  'PARTIAL',
  'FAILED',
  'ABORTED',
  'PAUSED_ALERT',
  'AWAITING_CONFIRM',
]);

export interface WebhookRequest {
  namespace: string;
  path: string;
  method: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  query: Readonly<Record<string, unknown>>;
  rawBody: Buffer;
}

export type WebhookOutcome =
  | { status: 202; body: { workflowRunId: string | null; duplicate?: boolean } }
  | { status: 200; body: { workflowRunId: string; status: RunStatus } }
  | { status: 200; body: { workflowRunId: string | null; duplicate: true } };

interface WebhookNodeConfig {
  respond: 'immediately' | 'on_finish';
  hmacSecret?: string;
}

function headerValue(headers: WebhookRequest['headers'], name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Сравнение hex-строк за постоянное время (разная длина — сразу `false`). */
export function safeHexEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

function nodeConfigOf(config: unknown): WebhookNodeConfig {
  const raw = (config ?? {}) as Record<string, unknown>;
  const hmac = raw['hmacSecret'];
  return {
    respond: raw['respond'] === 'on_finish' ? 'on_finish' : 'immediately',
    ...(typeof hmac === 'string' && hmac.length > 0 && { hmacSecret: hmac }),
  };
}

function unauthorized(): ElsyncError {
  // Без подробностей: не подсказываем, какой из способов не прошёл
  return new ElsyncError('WEBHOOK_UNAUTHORIZED', 'Неверный токен или подпись вебхука', undefined, {
    status: 401,
  });
}

/**
 * Приём вебхуков (V3-15, spec §5.1): поиск опубликованного TRIGGER-узла по
 * `namespace` + `path`, проверка токена (SHA-256 в `trigger_states.secret_hash`) или
 * HMAC-подписи, rate limit, item `{ method, path, query, headers, body, text }` с пометкой
 * внешних данных и запуск через `EventRunService` (очередь `workflow_runs`).
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);
  private readonly rateLimit = Number(
    process.env['ELSYNC_WEBHOOK_RATE_LIMIT'] ?? DEFAULT_RATE_LIMIT_PER_MIN,
  );
  /** Запасной счётчик без Redis: `triggerId:minute` → число запросов. */
  private readonly localCounters = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly secrets: SecretsService,
    private readonly artifacts: ArtifactsService,
    private readonly events: EventRunService,
  ) {}

  async receive(request: WebhookRequest): Promise<WebhookOutcome> {
    const tenantId = LOCAL_TENANT_ID;
    const trigger = await this.findPublishedTrigger(tenantId, request.namespace, request.path);
    const method = (trigger.config as { method?: string }).method ?? 'POST';
    if (method !== request.method.toUpperCase()) {
      throw new ElsyncError(
        'WEBHOOK_METHOD_NOT_ALLOWED',
        `Вебхук принимает только ${method}`,
        { allowed: method },
        { status: 405 },
      );
    }
    const node = trigger.workflowVersion.nodeInstances.find((n) => n.nodeKey === trigger.nodeKey);
    const config = nodeConfigOf(node?.config);
    await this.authenticate(tenantId, trigger.secretHash, config, request);
    await this.enforceRateLimit(trigger.id);

    const runId = randomUUID();
    const itemId = randomUUID();
    const contentSha256 = sha256(request.rawBody);
    const idempotencyKey = headerValue(request.headers, WEBHOOK_IDEMPOTENCY_HEADER) ?? '';
    const { json, binary } = await this.buildItem(runId, itemId, request);

    const result: EventRunResult = await this.events.start({
      tenantId,
      workflowId: trigger.workflowId,
      triggerStateId: trigger.id,
      triggerType: 'webhook',
      runId,
      items: [
        {
          json,
          ...(binary !== undefined && { binary }),
          itemKey: `webhook:${idempotencyKey || contentSha256}`,
          label: `${request.method.toUpperCase()} /${request.path}`,
          labels: { external: true },
        },
      ],
      dedup: { externalId: idempotencyKey, contentSha256 },
    });
    if (result.duplicate) {
      return { status: 200, body: { workflowRunId: result.workflowRunId, duplicate: true } };
    }
    if (config.respond === 'on_finish') {
      const status = await this.waitForSettled(result.workflowRunId);
      if (status !== null) {
        return { status: 200, body: { workflowRunId: result.workflowRunId, status } };
      }
    }
    return { status: 202, body: { workflowRunId: result.workflowRunId } };
  }

  /** Выдача/ротация токена: в БД — только SHA-256, значение возвращается один раз. */
  async issueToken(
    tenantId: string,
    workflowId: string,
    nodeId: string,
    origin: string,
  ): Promise<WebhookTokenResponse> {
    await this.requireWebhookRows(tenantId, workflowId, nodeId);
    const token = randomBytes(32).toString('base64url');
    // Все версии узла: токен переживает сохранение черновика и публикацию
    await this.prisma.triggerState.updateMany({
      where: { tenantId, workflowId, nodeKey: nodeId, type: 'WEBHOOK' },
      data: { secretHash: sha256(token) },
    });
    this.logger.log(`webhook token issued: workflow=${workflowId} node=${nodeId}`);
    return {
      nodeId,
      token,
      issuedAt: new Date().toISOString(),
      info: await this.info(tenantId, workflowId, nodeId, origin),
    };
  }

  async info(
    tenantId: string,
    workflowId: string,
    nodeId: string,
    origin: string,
  ): Promise<WebhookTriggerInfo> {
    const { workflow, rows } = await this.requireWebhookRows(tenantId, workflowId, nodeId);
    const row =
      rows.find((r) => r.workflowVersionId === workflow.publishedVersionId) ??
      rows.find((r) => r.workflowVersionId === workflow.draftVersionId) ??
      rows[0];
    if (!row) throw this.triggerNotFound(workflowId, nodeId);
    const node = await this.prisma.nodeInstance.findFirst({
      where: { tenantId, workflowVersionId: row.workflowVersionId, nodeKey: nodeId },
      select: { config: true },
    });
    const config = nodeConfigOf(node?.config);
    const trigger = row.config as { method?: 'GET' | 'POST'; path?: string };
    const path = trigger.path ?? '';
    return {
      workflowId,
      nodeId,
      namespace: workflow.namespace,
      path,
      method: trigger.method ?? 'POST',
      url: webhookUrl(origin, workflow.namespace, path),
      hasToken: row.secretHash !== null,
      respond: config.respond,
      hmac: config.hmacSecret !== undefined,
      published:
        workflow.status === 'PUBLISHED' && row.workflowVersionId === workflow.publishedVersionId,
    };
  }

  private async requireWebhookRows(tenantId: string, workflowId: string, nodeId: string) {
    const workflow = await this.prisma.workflow.findFirst({
      where: { id: workflowId, tenantId },
      select: {
        id: true,
        namespace: true,
        status: true,
        publishedVersionId: true,
        draftVersionId: true,
      },
    });
    if (!workflow) {
      throw new ElsyncError(
        'WORKFLOW_NOT_FOUND',
        'Сценарий не найден',
        { workflowId },
        {
          status: 404,
        },
      );
    }
    const rows = await this.prisma.triggerState.findMany({
      where: { tenantId, workflowId, nodeKey: nodeId, type: 'WEBHOOK' },
      select: { workflowVersionId: true, config: true, secretHash: true },
    });
    if (rows.length === 0) throw this.triggerNotFound(workflowId, nodeId);
    return { workflow, rows };
  }

  private triggerNotFound(workflowId: string, nodeId: string): ElsyncError {
    return new ElsyncError(
      'WEBHOOK_TRIGGER_NOT_FOUND',
      'У узла нет активации webhook',
      { workflowId, nodeId },
      { status: 404 },
    );
  }

  private async findPublishedTrigger(tenantId: string, namespace: string, path: string) {
    const candidates = await this.prisma.triggerState.findMany({
      where: {
        tenantId,
        type: 'WEBHOOK',
        enabled: true,
        config: { path: ['path'], equals: path },
        workflow: { namespace, status: 'PUBLISHED', enabled: true },
      },
      include: {
        workflow: { select: { publishedVersionId: true } },
        workflowVersion: { include: { nodeInstances: true } },
      },
    });
    const live = candidates.filter((t) => t.workflowVersionId === t.workflow.publishedVersionId);
    const [trigger, ...rest] = live;
    if (!trigger) {
      throw new ElsyncError(
        'WEBHOOK_NOT_FOUND',
        'Вебхук не найден',
        { namespace, path },
        {
          status: 404,
        },
      );
    }
    if (rest.length > 0) {
      throw new ElsyncError(
        'WEBHOOK_PATH_CONFLICT',
        'Несколько опубликованных сценариев используют этот путь вебхука',
        { namespace, path },
        { status: 409 },
      );
    }
    return trigger;
  }

  private async authenticate(
    tenantId: string,
    secretHash: string | null,
    config: WebhookNodeConfig,
    request: WebhookRequest,
  ): Promise<void> {
    const token = headerValue(request.headers, WEBHOOK_TOKEN_HEADER);
    if (token !== undefined && secretHash !== null && safeHexEquals(sha256(token), secretHash)) {
      return;
    }
    const signature = headerValue(request.headers, WEBHOOK_SIGNATURE_HEADER);
    if (signature !== undefined && config.hmacSecret !== undefined) {
      const secretId = config.hmacSecret.replace(/^secret:\/\//, '');
      let key: string;
      try {
        key = (await this.secrets.reveal(tenantId, secretId)).reveal();
      } catch (error) {
        this.logger.warn(`webhook hmac secret unavailable: ${describeError(error)}`);
        throw unauthorized();
      }
      const expected = createHmac('sha256', key).update(request.rawBody).digest('hex');
      const provided = signature.replace(/^sha256=/, '').toLowerCase();
      if (safeHexEquals(provided, expected)) return;
    }
    throw unauthorized();
  }

  private async enforceRateLimit(triggerId: string): Promise<void> {
    const minute = Math.floor(Date.now() / 60_000);
    const key = `elsync:webhook:rl:${triggerId}:${minute}`;
    let count: number;
    const client = this.redis.getClient();
    if (client) {
      count = await client.incr(key);
      if (count === 1) await client.expire(key, 120);
    } else {
      for (const k of this.localCounters.keys()) {
        if (!k.endsWith(`:${minute}`)) this.localCounters.delete(k);
      }
      count = (this.localCounters.get(key) ?? 0) + 1;
      this.localCounters.set(key, count);
    }
    if (count > this.rateLimit) {
      throw new ElsyncError(
        'WEBHOOK_RATE_LIMITED',
        'Слишком много запросов к вебхуку',
        { limitPerMinute: this.rateLimit },
        { status: 429 },
      );
    }
  }

  /** Item вебхука: тело — внешние данные (`wrapExternalData`), тяжёлое — артефактом. */
  private async buildItem(
    runId: string,
    itemId: string,
    request: WebhookRequest,
  ): Promise<{ json: Record<string, unknown>; binary?: Record<string, IBinaryFileRef> }> {
    const contentType = headerValue(request.headers, 'content-type') ?? '';
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_HEADERS) {
      const value = headerValue(request.headers, name);
      if (value !== undefined) headers[name] = value.slice(0, 512);
    }
    const text = request.rawBody.toString('utf8');
    const json: Record<string, unknown> = {
      method: request.method.toUpperCase(),
      path: request.path,
      query: request.query,
      headers,
      receivedAt: new Date().toISOString(),
      external: true,
      sizeBytes: request.rawBody.byteLength,
    };
    if (request.rawBody.byteLength === 0) return { json };
    json['text'] = wrapExternalData({
      source: 'webhook',
      id: itemId,
      content: text,
      maxChars: WEBHOOK_TEXT_MAX_CHARS,
    });
    if (request.rawBody.byteLength <= WEBHOOK_INLINE_BODY_BYTES) {
      json['body'] = contentType.includes('json') ? parseJsonOr(text) : text;
      return { json };
    }
    const mime = /^[\w.+-]+\/[\w.+-]+/.exec(contentType)?.[0] ?? 'application/octet-stream';
    const ref = await this.artifacts.write(
      runId,
      itemId,
      'webhook-body.bin',
      request.rawBody,
      mime,
    );
    return {
      json,
      binary: {
        body: {
          uri: ref.uri,
          mimeType: ref.mime,
          fileName: ref.name,
          sizeBytes: ref.sizeBytes,
          sha256: ref.sha256,
        },
      },
    };
  }

  private async waitForSettled(runId: string): Promise<RunStatus | null> {
    const deadline = Date.now() + WEBHOOK_ON_FINISH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const run = await this.prisma.workflowRun.findUnique({
        where: { id: runId },
        select: { status: true },
      });
      if (run && SETTLED.has(run.status)) return run.status;
      await new Promise((resolve) => setTimeout(resolve, ON_FINISH_POLL_MS));
    }
    return null;
  }
}

function parseJsonOr(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Невалидный JSON — отдаём узлам строкой, запрос не отклоняем
    return text;
  }
}
