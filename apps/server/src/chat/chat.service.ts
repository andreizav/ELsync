import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  ChatTargetSchema,
  type ChatCard,
  type ChatMessage,
  type ChatTarget,
  type ChatThread,
  type CreateChatThreadRequest,
  type PostChatMessageRequest,
  type PostChatMessageResponse,
  type UpdateChatThreadRequest,
} from '@elsync/shared';
import { AgentJobsQueueService } from '../agents/agent-jobs-queue.service.js';
import { AgentJobsService } from '../agents/agent-jobs.service.js';
import { CliAgentsService } from '../agents/cli-agents.service.js';
import type { AuditActor } from '../audit/audit.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { EventRunService } from '../triggers/event-run.service.js';
import { toChatMessageDto, toChatThreadDto } from './chat-mapper.js';
import { ChatRealtimeQueueService } from './chat-realtime-queue.service.js';

/**
 * Чат проекта (§3.7, §8.2, T08a/T08b, V3-18):
 * - режим `CHAT_ONLY`: DB-First — `INSERT (QUEUED)` + задача `chat_realtime`, ответ (провайдер или
 *   CLI в `--permission-mode plan`) печатает воркер `ChatEngineService` потоком и одним `UPDATE`;
 * - режим `FILE_WRITE`: только с CLI-целью; постановка/продолжение `AgentJob` `CHAT_FILE_WRITE`
 *   в worktree `CHAT`, ответ и `fileDiff` приходят событием `chat.message`;
 * - переключение `target` и `mode` с проверкой `FILE_WRITE => cli`.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly agentJobs: AgentJobsService,
    private readonly agentJobsQueue: AgentJobsQueueService,
    private readonly cliAgents: CliAgentsService,
    private readonly events: EventRunService,
    private readonly chatQueue: ChatRealtimeQueueService,
  ) {}

  async listThreads(tenantId: string): Promise<ChatThread[]> {
    const rows = await this.prisma.chatThread.findMany({
      where: { tenantId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map(toChatThreadDto);
  }

  async getThread(tenantId: string, id: string): Promise<ChatThread> {
    const row = await this.prisma.chatThread.findFirst({ where: { id, tenantId } });
    if (!row) {
      throw new ElsyncError(
        'CHAT_THREAD_NOT_FOUND',
        'Тред чата не найден',
        { id },
        { status: 404 },
      );
    }
    return toChatThreadDto(row);
  }

  async createThread(tenantId: string, body: CreateChatThreadRequest): Promise<ChatThread> {
    this.assertModeAndTarget(body.mode, body.target);
    await this.assertTargetExists(tenantId, body.target);

    if (body.folderId) {
      const folder = await this.prisma.folder.findFirst({
        where: { id: body.folderId, tenantId },
        select: { id: true },
      });
      if (!folder) {
        throw new ElsyncError(
          'FOLDER_NOT_FOUND',
          'Папка не найдена',
          { folderId: body.folderId },
          { status: 404 },
        );
      }
    }
    if (body.routineId) {
      const routine = await this.prisma.workflow.findFirst({
        where: { id: body.routineId, tenantId },
        select: { id: true },
      });
      if (!routine) {
        throw new ElsyncError(
          'ROUTINE_NOT_FOUND',
          'Рутина не найдена',
          { routineId: body.routineId },
          { status: 404 },
        );
      }
    }

    const row = await this.prisma.chatThread.create({
      data: {
        tenantId,
        title: body.title ?? 'Новый диалог',
        mode: body.mode,
        target: body.target as unknown as Prisma.InputJsonValue,
        workflowId: body.routineId ?? null,
        folderId: body.folderId ?? null,
      },
    });
    return toChatThreadDto(row);
  }

  async updateThread(
    tenantId: string,
    id: string,
    body: UpdateChatThreadRequest,
  ): Promise<ChatThread> {
    const existing = await this.prisma.chatThread.findFirst({ where: { id, tenantId } });
    if (!existing) {
      throw new ElsyncError(
        'CHAT_THREAD_NOT_FOUND',
        'Тред чата не найден',
        { id },
        { status: 404 },
      );
    }

    const nextMode = body.mode ?? existing.mode;
    const nextTarget = body.target ?? ChatTargetSchema.parse(existing.target);
    this.assertModeAndTarget(nextMode, nextTarget);
    if (body.target) {
      await this.assertTargetExists(tenantId, body.target);
    }

    const updated = await this.prisma.chatThread.update({
      where: { id },
      data: {
        ...(body.title !== undefined && { title: body.title }),
        ...(body.mode !== undefined && { mode: body.mode }),
        ...(body.target !== undefined && {
          target: body.target as unknown as Prisma.InputJsonValue,
        }),
      },
    });
    return toChatThreadDto(updated);
  }

  async deleteThread(tenantId: string, id: string): Promise<void> {
    const existing = await this.prisma.chatThread.findFirst({
      where: { id, tenantId },
      select: { id: true },
    });
    if (!existing) {
      throw new ElsyncError(
        'CHAT_THREAD_NOT_FOUND',
        'Тред чата не найден',
        { id },
        { status: 404 },
      );
    }
    await this.prisma.chatThread.delete({ where: { id } });
  }

  async listMessages(tenantId: string, threadId: string): Promise<ChatMessage[]> {
    await this.getThread(tenantId, threadId);
    const rows = await this.prisma.chatMessage.findMany({
      where: { tenantId, threadId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toChatMessageDto);
  }

  async postMessage(
    tenantId: string,
    threadId: string,
    body: PostChatMessageRequest,
    actor: AuditActor = {},
  ): Promise<PostChatMessageResponse> {
    const thread = await this.getThread(tenantId, threadId);
    this.assertModeAndTarget(thread.mode, thread.target);

    const commandReply = await this.tryChatCommand(tenantId, thread.id, body, actor);
    if (commandReply) return commandReply;

    if (thread.mode === 'FILE_WRITE') {
      return this.postFileWriteMessage(tenantId, thread, body, actor);
    }

    return this.enqueueReadOnlyReply(tenantId, thread, body);
  }

  private async postFileWriteMessage(
    tenantId: string,
    thread: ChatThread,
    body: PostChatMessageRequest,
    actor: AuditActor,
  ): Promise<PostChatMessageResponse> {
    if (thread.target.type !== 'cli') {
      throw new ElsyncError(
        'CHAT_MODE_TARGET_INVALID',
        'Режим FILE_WRITE работает только с CLI-агентом',
        { mode: thread.mode, targetType: thread.target.type },
        { status: 400 },
      );
    }

    const existingJob = thread.worktreeJobId
      ? await this.prisma.agentJob.findFirst({
          where: { id: thread.worktreeJobId, tenantId },
          select: { id: true, status: true },
        })
      : null;

    const canResume =
      existingJob !== null &&
      existingJob.status !== 'PUBLISHED' &&
      existingJob.status !== 'DISCARDED';

    if (canResume) {
      if (
        this.agentJobsQueue.isJobActive(existingJob.id) ||
        existingJob.status === 'QUEUED' ||
        existingJob.status === 'PREPARING' ||
        existingJob.status === 'RUNNING' ||
        existingJob.status === 'TESTING' ||
        existingJob.status === 'PUBLISHING'
      ) {
        throw new ElsyncError(
          'AGENT_JOB_BUSY',
          'Задача сейчас выполняется; дождитесь завершения текущего шага',
          { jobId: existingJob.id, status: existingJob.status },
          { status: 409 },
        );
      }
    }

    const userMsgRow = await this.prisma.chatMessage.create({
      data: {
        tenantId,
        threadId: thread.id,
        role: 'user',
        content: body.text,
      },
    });

    try {
      let jobId: string;
      if (canResume) {
        await this.agentJobs.postMessage(
          tenantId,
          existingJob.id,
          { text: body.text, inputMode: body.inputMode },
          actor,
        );
        jobId = existingJob.id;
      } else {
        const job = await this.agentJobs.createJob(
          tenantId,
          {
            kind: 'CHAT_FILE_WRITE',
            text: body.text,
            inputMode: body.inputMode,
            model: {
              agent: thread.target.agent,
              ...(thread.target.modelId !== undefined && { modelId: thread.target.modelId }),
            },
            chatThreadId: thread.id,
          },
          actor,
        );
        jobId = job.id;
      }

      await this.prisma.chatThread.update({
        where: { id: thread.id },
        data: { updatedAt: new Date() },
      });

      return { message: toChatMessageDto(userMsgRow), jobId };
    } catch (error) {
      await this.prisma.chatMessage.delete({ where: { id: userMsgRow.id } }).catch(() => {});
      throw error;
    }
  }

  /**
   * V3-18 DB-First (spec §1.12): одна транзакция — реплика пользователя (`COMPLETED`), реплика
   * ассистента (`INSERT … QUEUED`, пустой текст) и `updatedAt` треда; затем задача
   * `chat_realtime`. Текст ответа печатается потоком (`chat.stream.delta`, только RAM), итог —
   * один `UPDATE` реплики в воркере (`ChatEngineService`). Один ответ на тред за раз.
   */
  private async enqueueReadOnlyReply(
    tenantId: string,
    thread: ChatThread,
    body: PostChatMessageRequest,
  ): Promise<PostChatMessageResponse> {
    if (thread.target.type === 'cli') {
      // CLI-агент должен существовать до записи реплик (ошибка — сразу ответом на POST).
      await this.cliAgents.resolveForJob(tenantId, thread.target.agent);
    }
    this.chatQueue.assertAvailable();

    const busy = await this.prisma.chatMessage.findFirst({
      where: { tenantId, threadId: thread.id, role: 'assistant', status: 'QUEUED' },
      select: { id: true },
    });
    if (busy) {
      throw new ElsyncError(
        'CHAT_THREAD_BUSY',
        'Ассистент ещё отвечает в этом треде; дождитесь окончания ответа',
        { threadId: thread.id, messageId: busy.id },
        { status: 409 },
      );
    }

    // Порядок в ленте — по createdAt: ответ строго после вопроса даже в одной транзакции.
    const userAt = new Date();
    const replyAt = new Date(userAt.getTime() + 1);
    const modelUsed =
      thread.target.type === 'provider'
        ? thread.target.modelId
        : (thread.target.modelId ?? thread.target.agent);
    const [userRow, replyRow] = await this.prisma.$transaction(async (tx) => {
      const user = await tx.chatMessage.create({
        data: {
          tenantId,
          threadId: thread.id,
          role: 'user',
          content: body.text,
          createdAt: userAt,
        },
      });
      const reply = await tx.chatMessage.create({
        data: {
          tenantId,
          threadId: thread.id,
          role: 'assistant',
          content: '',
          status: 'QUEUED',
          modelUsed: modelUsed.slice(0, 200),
          createdAt: replyAt,
        },
      });
      await tx.chatThread.update({
        where: { id: thread.id, tenantId },
        data: { updatedAt: replyAt },
      });
      return [user, reply] as const;
    });

    try {
      await this.chatQueue.enqueue({
        tenantId,
        threadId: thread.id,
        userMessageId: userRow.id,
        replyMessageId: replyRow.id,
        ...(body.context !== undefined && { context: body.context }),
      });
    } catch (error) {
      // Постановка не удалась — это и есть финальный UPDATE реплики (FAILED), не тихий сбой.
      const failed = await this.prisma.chatMessage.update({
        where: { id: replyRow.id, status: 'QUEUED' },
        data: { status: 'FAILED', content: 'Не удалось поставить ответ в очередь chat_realtime' },
      });
      this.realtime.publish(tenantId, 'chat.message', toChatMessageDto(failed), {
        chatId: thread.id,
      });
      throw error;
    }

    const reply = toChatMessageDto(replyRow);
    this.realtime.publish(tenantId, 'chat.message', reply, { chatId: thread.id });
    return { message: toChatMessageDto(userRow), reply };
  }

  /**
   * V3-15: `/команда аргументы` запускает опубликованные сценарии с `chat.command.trigger`
   * этой команды (item `{ command, args, threadId }`), ответ — карточка `{ type: 'run' }`.
   * Команда без сценария — обычное сообщение чата.
   */
  private async tryChatCommand(
    tenantId: string,
    threadId: string,
    body: PostChatMessageRequest,
    actor: AuditActor,
  ): Promise<PostChatMessageResponse | null> {
    const parsed = parseChatCommand(body.text);
    if (!parsed) return null;
    const candidates = await this.prisma.triggerState.findMany({
      where: {
        tenantId,
        type: 'CHAT_COMMAND',
        enabled: true,
        config: { path: ['command'], equals: parsed.command },
        workflow: { status: 'PUBLISHED', enabled: true },
      },
      include: { workflow: { select: { name: true, publishedVersionId: true } } },
      orderBy: { workflowId: 'asc' },
    });
    const triggers = candidates.filter(
      (t) => t.workflowVersionId === t.workflow.publishedVersionId,
    );
    if (triggers.length === 0) return null;

    const userMsgRow = await this.prisma.chatMessage.create({
      data: { tenantId, threadId, role: 'user', content: body.text },
    });
    const contentSha256 = createHash('sha256').update(body.text).digest('hex');
    const cards: ChatCard[] = [];
    const names: string[] = [];
    for (const trigger of triggers) {
      const result = await this.events.start({
        tenantId,
        workflowId: trigger.workflowId,
        triggerStateId: trigger.id,
        triggerType: 'chat_command',
        items: [
          {
            json: { command: parsed.command, args: parsed.args, threadId },
            itemKey: `chat:${userMsgRow.id}`,
            label: parsed.command,
          },
        ],
        dedup: { externalId: userMsgRow.id, contentSha256 },
        ...(actor.userId !== undefined && { userId: actor.userId }),
      });
      if (result.workflowRunId !== null) {
        cards.push({ type: 'run', workflowRunId: result.workflowRunId });
        names.push(trigger.workflow.name);
      }
    }
    const assistantMsgRow = await this.prisma.chatMessage.create({
      data: {
        tenantId,
        threadId,
        role: 'assistant',
        content: `Запущено по команде ${parsed.command}: ${names.map((n) => `«${n}»`).join(', ')}`,
        cards: cards as unknown as Prisma.InputJsonValue,
      },
    });
    await this.prisma.chatThread.update({
      where: { id: threadId },
      data: { updatedAt: new Date() },
    });
    const reply = toChatMessageDto(assistantMsgRow);
    this.realtime.publish(tenantId, 'chat.message', reply, { chatId: threadId });
    return { message: toChatMessageDto(userMsgRow), reply };
  }

  private assertModeAndTarget(mode: 'CHAT_ONLY' | 'FILE_WRITE', target: ChatTarget): void {
    if (mode === 'FILE_WRITE' && target.type !== 'cli') {
      throw new ElsyncError(
        'CHAT_MODE_TARGET_INVALID',
        'Режим FILE_WRITE работает только с CLI-агентом',
        { mode, targetType: target.type },
        { status: 400 },
      );
    }
  }

  private async assertTargetExists(tenantId: string, target: ChatTarget): Promise<void> {
    if (target.type === 'provider') {
      const p = await this.prisma.aiProvider.findFirst({
        where: { id: target.providerId, tenantId },
        select: { id: true },
      });
      if (!p) {
        throw new ElsyncError(
          'PROVIDER_NOT_FOUND',
          'Провайдер для треда чата не найден',
          { providerId: target.providerId },
          { status: 404 },
        );
      }
    }
  }
}

/** `/команда аргументы` → `{ command, args }` (формат команды — как у `activation.command`). */
export function parseChatCommand(text: string): { command: string; args: string } | null {
  const match = /^(\/[a-z0-9][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match?.[1]) return null;
  return { command: match[1], args: (match[2] ?? '').trim() };
}
