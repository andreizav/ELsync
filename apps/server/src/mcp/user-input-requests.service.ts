import { Injectable } from '@nestjs/common';
import {
  AgentPromptSchema,
  UserInputRequestSchema,
  type AnswerUserInputSecretResponse,
  type AskUserInput,
  type UserInputAnswer,
  type UserInputRequest,
  type UserInputRequestsQuery,
} from '@elsync/shared';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  Prisma,
  type UserInputRequest as UserInputRequestRow,
} from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { settingSecretName } from '../settings/settings.service.js';
import {
  ALLOWLIST_CONFIRM_TITLE,
  buildAllowlistDetailsFromPaths,
  extractAllowlistPathsFromBody,
} from '../worktrees/allowlist-confirm.js';

const POLL_INTERVAL_MS = 250;

export type AskUserWaitResult =
  | { ok: true; status: 'ANSWERED'; secretRef?: string; answer?: unknown }
  | { ok: false; status: 'CANCELLED' | 'EXPIRED'; message: string };

export function toUserInputRequestDto(row: UserInputRequestRow): UserInputRequest {
  const allowlistPaths =
    row.kind === 'CONFIRM' && row.title === ALLOWLIST_CONFIRM_TITLE
      ? extractAllowlistPathsFromBody(row.body)
      : null;
  const details = allowlistPaths ? buildAllowlistDetailsFromPaths(allowlistPaths) : undefined;

  return UserInputRequestSchema.parse({
    id: row.id,
    jobId: row.jobId,
    kind: row.kind,
    title: row.title,
    body: row.body,
    ...(row.options !== null && { options: row.options }),
    ...(details !== undefined && { details }),
    ...(row.settingKey !== null && { settingKey: row.settingKey }),
    ...(row.qrPayload !== null && { qrPayload: row.qrPayload }),
    status: row.status,
    ...(row.expiresAt !== null && { expiresAt: row.expiresAt.toISOString() }),
  });
}

/**
 * Управление карточками запросов агента к пользователю (`user_input_requests`, §8.2, §10.3):
 * - создание PENDING карточки и long-poll ожидание ответа в `ask_user`;
 * - REST просмотр и ответы (в т.ч. `POST :id/secret` через `SecretsService` без возврата значения).
 */
@Injectable()
export class UserInputRequestsService {
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeService,
  ) {}

  notify(requestId: string): void {
    const callbacks = this.waiters.get(requestId);
    if (!callbacks) return;
    for (const wake of callbacks) {
      wake();
    }
  }

  async list(tenantId: string, query: UserInputRequestsQuery): Promise<UserInputRequest[]> {
    const rows = await this.prisma.userInputRequest.findMany({
      where: {
        tenantId,
        ...(query.status !== undefined && { status: query.status }),
        ...(query.jobId !== undefined && { jobId: query.jobId }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toUserInputRequestDto);
  }

  async createAndWait(
    tenantId: string,
    jobId: string,
    input: AskUserInput,
    actor: AuditActor,
    signal?: AbortSignal,
  ): Promise<AskUserWaitResult> {
    const job = await this.prisma.agentJob.findFirst({
      where: { id: jobId, tenantId },
      include: { worktree: { select: { workflowId: true } } },
    });
    if (!job) {
      throw new ElsyncError(
        'AGENT_JOB_NOT_FOUND',
        'Агентская задача не найдена',
        { jobId },
        { status: 404 },
      );
    }

    const promptParsed = AgentPromptSchema.safeParse(job.prompt);
    const routineId =
      (promptParsed.success ? promptParsed.data.routineId : undefined) ??
      job.worktree?.workflowId ??
      undefined;

    const requestedMs = input.timeoutMin * 60_000;
    const maxCapRaw = Number(process.env['ELSYNC_ASK_USER_MAX_TIMEOUT_MS']);
    const timeoutMs =
      Number.isFinite(maxCapRaw) && maxCapRaw > 0 ? Math.min(requestedMs, maxCapRaw) : requestedMs;
    const deadline = Date.now() + timeoutMs;
    const expiresAt = new Date(deadline);

    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.userInputRequest.create({
        data: {
          tenantId,
          jobId,
          kind: input.kind,
          title: input.title,
          body: input.body,
          options:
            input.options !== undefined
              ? (input.options as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
          settingKey: input.settingKey ?? null,
          qrPayload: input.qrPayload ?? null,
          status: 'PENDING',
          expiresAt,
        },
      });

      await tx.agentJob.update({
        where: { id: jobId },
        data: { status: 'WAITING_USER' },
      });

      await this.audit.record(
        {
          tenantId,
          actor: { ...actor, agentJobId: jobId },
          action: 'agent_job.input_request.create',
          target: `user_input_request:${row.id}`,
          details: {
            kind: input.kind,
            title: input.title,
            ...(input.settingKey !== undefined && { settingKey: input.settingKey }),
          },
        },
        tx,
      );

      return row;
    });

    const dto = toUserInputRequestDto(created);
    this.realtime.publish(tenantId, 'agent.input_request', dto, { jobId });
    this.realtime.publish(
      tenantId,
      'agent.job.status',
      { jobId, status: 'WAITING_USER' },
      { jobId, ...(routineId && { routineId }) },
    );

    for (;;) {
      if (signal?.aborted) {
        await this.prisma.userInputRequest.updateMany({
          where: { id: created.id, tenantId, status: 'PENDING' },
          data: { status: 'CANCELLED' },
        });
        await this.restoreJobRunning(tenantId, jobId, routineId);
        throw new ElsyncError(
          'MCP_TOOL_ABORTED',
          'Ожидание ответа пользователя прервано',
          { requestId: created.id },
          { status: 499 },
        );
      }

      const row = await this.prisma.userInputRequest.findFirst({
        where: { id: created.id, tenantId },
      });
      if (!row) {
        throw new ElsyncError(
          'USER_INPUT_REQUEST_NOT_FOUND',
          'Карточка запроса удалена',
          { requestId: created.id },
          { status: 404 },
        );
      }

      if (row.status === 'ANSWERED') {
        await this.restoreJobRunning(tenantId, jobId, routineId);
        if (row.kind === 'SECRET') {
          const ansObj =
            typeof row.answer === 'object' && row.answer !== null && !Array.isArray(row.answer)
              ? (row.answer as Record<string, unknown>)
              : null;
          const secretRef =
            typeof ansObj?.['secretRef'] === 'string' ? ansObj['secretRef'] : undefined;
          return { ok: true, status: 'ANSWERED', secretRef };
        }
        return { ok: true, status: 'ANSWERED', answer: row.answer };
      }

      if (row.status === 'CANCELLED') {
        return { ok: false, status: 'CANCELLED', message: 'Запрос отменён пользователем' };
      }

      const remaining = deadline - Date.now();
      if (row.status === 'EXPIRED' || remaining <= 0) {
        await this.prisma.userInputRequest.updateMany({
          where: { id: created.id, tenantId, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        });
        await this.restoreJobRunning(tenantId, jobId, routineId);
        return { ok: false, status: 'EXPIRED', message: 'Время ожидания ответа истекло' };
      }

      await this.waitForSignal(created.id, Math.min(POLL_INTERVAL_MS, remaining), signal);
    }
  }

  async answer(
    tenantId: string,
    id: string,
    body: UserInputAnswer,
    actor: AuditActor,
  ): Promise<UserInputRequest> {
    if (body.requestId !== id) {
      throw new ElsyncError(
        'VALIDATION_FAILED',
        'requestId в теле должен совпадать с параметром :id',
        { id, requestId: body.requestId },
        { status: 400 },
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.userInputRequest.findFirst({ where: { id, tenantId } });
      if (!existing) {
        throw new ElsyncError(
          'USER_INPUT_REQUEST_NOT_FOUND',
          'Карточка запроса не найдена',
          { id },
          { status: 404 },
        );
      }
      if (existing.kind === 'SECRET' && !body.secretId) {
        throw new ElsyncError(
          'USER_INPUT_SECRET_ENDPOINT_REQUIRED',
          'Для запросов kind=SECRET используйте POST /user-input-requests/:id/secret',
          { id },
          { status: 400 },
        );
      }
      if (existing.status !== 'PENDING') {
        throw new ElsyncError(
          'USER_INPUT_REQUEST_NOT_PENDING',
          `Карточка ${id} уже закрыта (${existing.status})`,
          { id, status: existing.status },
          { status: 409 },
        );
      }

      let storedAnswer: Record<string, unknown>;
      if (existing.kind === 'SECRET' && body.secretId) {
        await this.secrets.meta(tenantId, body.secretId, tx);
        storedAnswer = { secretRef: `secret://${body.secretId}` };
      } else {
        storedAnswer = {
          ...(body.text !== undefined && { text: body.text }),
          ...(body.choiceIds !== undefined && { choiceIds: body.choiceIds }),
          ...(body.confirmed !== undefined && { confirmed: body.confirmed }),
          ...(body.secretId !== undefined && { secretId: body.secretId }),
          ...(body.folder !== undefined && { folder: body.folder }),
        };
      }

      const claimed = await tx.userInputRequest.updateMany({
        where: { id, tenantId, status: 'PENDING' },
        data: {
          status: 'ANSWERED',
          answer: storedAnswer as Prisma.InputJsonValue,
          answeredAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        throw new ElsyncError(
          'USER_INPUT_REQUEST_NOT_PENDING',
          'Карточка запроса уже обработана',
          { id },
          { status: 409 },
        );
      }

      const row = await tx.userInputRequest.findUniqueOrThrow({ where: { id } });

      await this.audit.record(
        {
          tenantId,
          actor: { ...actor, agentJobId: existing.jobId },
          action: 'user_input_request.answer',
          target: `user_input_request:${id}`,
          details: { kind: existing.kind },
        },
        tx,
      );

      return row;
    });

    this.notify(id);
    return toUserInputRequestDto(updated);
  }

  async answerSecret(
    tenantId: string,
    id: string,
    value: string,
    actor: AuditActor,
  ): Promise<AnswerUserInputSecretResponse> {
    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.userInputRequest.findFirst({ where: { id, tenantId } });
      if (!existing) {
        throw new ElsyncError(
          'USER_INPUT_REQUEST_NOT_FOUND',
          'Карточка запроса не найдена',
          { id },
          { status: 404 },
        );
      }
      if (existing.kind !== 'SECRET') {
        throw new ElsyncError(
          'USER_INPUT_NOT_SECRET',
          `Карточка ${id} имеет тип ${existing.kind}, а не SECRET`,
          { id, kind: existing.kind },
          { status: 400 },
        );
      }
      if (existing.status !== 'PENDING') {
        throw new ElsyncError(
          'USER_INPUT_REQUEST_NOT_PENDING',
          `Карточка ${id} уже закрыта (${existing.status})`,
          { id, status: existing.status },
          { status: 409 },
        );
      }

      const secretName = existing.settingKey
        ? settingSecretName(existing.settingKey)
        : `user_input:${existing.jobId}:${existing.id}`;
      const meta = await this.secrets.put(
        tenantId,
        secretName,
        value,
        { ...actor, agentJobId: existing.jobId },
        tx,
      );

      if (existing.settingKey) {
        const def = await tx.settingDefinition.findUnique({
          where: { tenantId_key: { tenantId, key: existing.settingKey } },
          select: { id: true, type: true },
        });
        if (def && def.type === 'secret') {
          await tx.settingValue.upsert({
            where: { definitionId: def.id },
            create: {
              tenantId,
              definitionId: def.id,
              value: Prisma.DbNull,
              secretId: meta.secretId,
            },
            update: { value: Prisma.DbNull, secretId: meta.secretId },
          });
        }
      }

      const secretRef = `secret://${meta.secretId}`;
      const claimed = await tx.userInputRequest.updateMany({
        where: { id, tenantId, status: 'PENDING' },
        data: {
          status: 'ANSWERED',
          answer: { secretRef } as Prisma.InputJsonValue,
          answeredAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        throw new ElsyncError(
          'USER_INPUT_REQUEST_NOT_PENDING',
          'Карточка запроса уже обработана',
          { id },
          { status: 409 },
        );
      }

      await this.audit.record(
        {
          tenantId,
          actor: { ...actor, agentJobId: existing.jobId },
          action: 'user_input_request.secret',
          target: `user_input_request:${id}`,
          details: {
            secretId: meta.secretId,
            last4: meta.last4,
            ...(existing.settingKey !== null && { settingKey: existing.settingKey }),
          },
        },
        tx,
      );

      return { secretId: meta.secretId, last4: meta.last4 };
    });

    this.notify(id);
    return result;
  }

  private async restoreJobRunning(
    tenantId: string,
    jobId: string,
    routineId: string | undefined,
  ): Promise<void> {
    const res = await this.prisma.agentJob.updateMany({
      where: { id: jobId, tenantId, status: 'WAITING_USER' },
      data: { status: 'RUNNING' },
    });
    if (res.count > 0) {
      this.realtime.publish(
        tenantId,
        'agent.job.status',
        { jobId, status: 'RUNNING' },
        { jobId, ...(routineId && { workflowId: routineId }) },
      );
    }
  }

  private waitForSignal(requestId: string, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      let set = this.waiters.get(requestId);
      if (!set) {
        set = new Set();
        this.waiters.set(requestId, set);
      }

      const cleanup = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onDone);
        set?.delete(onDone);
        if (set && set.size === 0) {
          this.waiters.delete(requestId);
        }
        resolve();
      };

      const onDone = (): void => cleanup();
      set.add(onDone);
      signal?.addEventListener('abort', onDone, { once: true });

      const timer = setTimeout(onDone, ms);
      timer.unref();
    });
  }
}
