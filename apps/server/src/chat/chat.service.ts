import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  canRoleUseChatWork,
  orchestratorForChatTarget,
  type ChatCard,
  type ChatMessage,
  type ChatTarget,
  type ChatThread,
  type CreateChatThreadRequest,
  type PostChatMessageRequest,
  type PostChatMessageResponse,
  type Role,
  type UpdateChatThreadRequest,
  parseChatAccessCommand,
  type ChatAccessMode,
} from '@elsync/shared';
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
 * Чат проекта (§3.7, §8.2, V3-18, V3-11b). По умолчанию строго Read-Only; команда `/work`
 * переключает тред с CLI-целью в режим полного контроля над репозиторием, `/read` — обратно.
 * Read-Only:
 * DB-First — `INSERT (QUEUED)` + задача `chat_realtime`, ответ (провайдер или CLI в
 * `--permission-mode plan`) печатает воркер `ChatEngineService` потоком и одним `UPDATE`;
 * вложения-документы сохраняются с репликой пользователя и попадают в промпт через
 * `wrapExternalData()`. Разделения «Общение / Создание файлов» нет (V3-11b): изменения файлов —
 * только `agent_instructions` → git worktree (V3-19).
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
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
    role: Role = 'OWNER',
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

    if (body.target) {
      await this.assertTargetExists(tenantId, body.target);
    }
    const nextTarget = body.target ?? toChatThreadDto(existing).target;
    if (body.accessMode === 'work') {
      await this.assertWorkAllowed(tenantId, nextTarget, role);
    }
    // Новая цель без права `/work` (провайдер или CLI-модель «только чтение») возвращает `read`.
    const dropWork =
      body.accessMode === 'read' ||
      (body.target !== undefined &&
        existing.mode === 'FILE_WRITE' &&
        !(await this.workAllowedFor(tenantId, body.target)));

    const updated = await this.prisma.chatThread.update({
      where: { id },
      data: {
        ...(body.title !== undefined && { title: body.title }),
        ...(body.target !== undefined && {
          target: body.target as unknown as Prisma.InputJsonValue,
        }),
        ...(body.archived !== undefined && {
          archivedAt: body.archived ? new Date() : null,
        }),
        ...(body.accessMode === 'work' && { mode: 'FILE_WRITE' as const }),
        ...(dropWork && { mode: 'CHAT_ONLY' as const }),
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
    role: Role = 'OWNER',
  ): Promise<PostChatMessageResponse> {
    const thread = await this.getThread(tenantId, threadId);

    const accessMode = parseChatAccessCommand(body.text);
    if (accessMode) return this.switchAccessMode(tenantId, thread, accessMode, role);

    const commandReply = await this.tryChatCommand(tenantId, thread.id, body, actor);
    if (commandReply) return commandReply;

    return this.enqueueReadOnlyReply(tenantId, thread, body);
  }

  /**
   * Режим `/work` разрешён ролям `OWNER | ADMIN` и моделям, для которых подключён CLI-оркестратор
   * и включено право WORK в Настройках → CLI-агенты.
   */
  private async resolveWorkTarget(
    tenantId: string,
    target: ChatThread['target'],
  ): Promise<{ ok: true; agent: 'claude_cli' | 'gemini_cli'; modelId?: string } | { ok: false }> {
    if (target.type === 'cli') {
      return {
        ok: true,
        agent: target.agent,
        ...(target.modelId !== undefined && { modelId: target.modelId }),
      };
    }
    const provider = await this.prisma.aiProvider.findFirst({
      where: { id: target.providerId, tenantId },
      select: { type: true },
    });
    const choice = orchestratorForChatTarget(target, provider?.type);
    if (!choice.ok) return { ok: false };
    await this.cliAgents.ensureDiscovered(tenantId);
    const cliType = choice.agent === 'gemini_cli' ? 'GEMINI_CLI' : 'CLAUDE_CLI';
    const cliRow = await this.prisma.cliAgent.findFirst({
      where: { tenantId, type: cliType },
      select: { lastCheckOk: true },
    });
    if (!cliRow || cliRow.lastCheckOk === false) return { ok: false };
    return {
      ok: true,
      agent: choice.agent,
      ...(choice.modelId !== undefined && { modelId: choice.modelId }),
    };
  }

  private async workAllowedFor(tenantId: string, target: ChatThread['target']): Promise<boolean> {
    const resolved = await this.resolveWorkTarget(tenantId, target);
    if (!resolved.ok) return false;
    return this.cliAgents.isChatWorkAllowed(tenantId, resolved.agent, resolved.modelId);
  }

  private async assertWorkAllowed(
    tenantId: string,
    target: ChatThread['target'],
    role: Role = 'OWNER',
  ): Promise<void> {
    if (!canRoleUseChatWork(role)) {
      throw new ElsyncError(
        'CHAT_WORK_ROLE_FORBIDDEN',
        'Вашей роли не разрешён режим /work и внесение изменений',
        { role },
        { status: 403 },
      );
    }
    const resolved = await this.resolveWorkTarget(tenantId, target);
    if (!resolved.ok) {
      throw new ElsyncError(
        'CHAT_WORK_TARGET_INVALID',
        'Режим /work недоступен для этой модели: нет подключённого CLI-оркестратора',
        { targetType: target.type },
        { status: 409 },
      );
    }
    if (!(await this.cliAgents.isChatWorkAllowed(tenantId, resolved.agent, resolved.modelId))) {
      throw new ElsyncError(
        'CHAT_WORK_NOT_ALLOWED',
        'Этой модели разрешено только чтение: права меняются в Настройки → CLI-агенты',
        { agent: resolved.agent, modelId: resolved.modelId ?? null },
        { status: 403 },
      );
    }
  }

  /**
   * `/work` — режим подготовки промпта-задач на исполнение в новом worktree; `/read` — чтение.
   * В ленту ничего не пишется: смену режима показывает индикатор композера (ответ — тред).
   */
  private async switchAccessMode(
    tenantId: string,
    thread: ChatThread,
    accessMode: ChatAccessMode,
    role: Role = 'OWNER',
  ): Promise<PostChatMessageResponse> {
    if (accessMode === 'work') await this.assertWorkAllowed(tenantId, thread.target, role);
    const updated = await this.prisma.chatThread.update({
      where: { id: thread.id, tenantId },
      data: { mode: accessMode === 'work' ? 'FILE_WRITE' : 'CHAT_ONLY' },
    });
    return { thread: toChatThreadDto(updated) };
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
          ...(body.attachments?.length && {
            attachments: body.attachments as unknown as Prisma.InputJsonValue,
          }),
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
        ...(body.replyLength !== undefined && { replyLength: body.replyLength }),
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
