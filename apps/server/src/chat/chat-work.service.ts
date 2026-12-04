import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import {
  AgentPromptSchema,
  type AgentJobStatus,
  type ChatWorkSession,
  type ChatWorkState,
  type PreviewStatus,
} from '@elsync/shared';
import { AgentJobsQueueService } from '../agents/agent-jobs-queue.service.js';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { PreviewInstanceManager } from '../preview/preview-instance.manager.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { WorktreeService } from '../worktrees/worktree.service.js';

/** Статусы задачи, при которых ветка закрыта: следующая правка откроет новую. */
const CLOSED_JOB_STATUSES: ReadonlySet<AgentJobStatus> = new Set(['PUBLISHED', 'DISCARDED']);

/**
 * Состояние открытого дерева `CHAT_WORK` треда (`GET /chat/threads/:id/work`, `chat.work.updated`):
 * когда пользователь в режиме `/work` нажимает «Отдать на исполнение», создаётся изолированный
 * worktree `feat/chat-*`; здесь читаются его дифф и статус превью до публикации или отмены.
 */
@Injectable()
export class ChatWorkService implements OnModuleInit {
  private readonly logger = new Logger(ChatWorkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly worktrees: WorktreeService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly agentQueue?: AgentJobsQueueService | null,
    @Optional() private readonly preview?: PreviewInstanceManager | null,
  ) {}

  onModuleInit(): void {
    this.agentQueue?.onChatWorkThreadUpdated((tenantId, threadId) => {
      void this.emitState(tenantId, threadId);
    });
    // Публикация или отмена закрывают ветку: тред увидит, что сессии больше нет.
    this.worktrees.onBeforeWorktreeCleanup(async (tenantId, jobId) => {
      const threads = await this.prisma.chatThread.findMany({
        where: { tenantId, worktreeJobId: jobId },
        select: { id: true },
      });
      for (const thread of threads) {
        this.realtime.publish(
          tenantId,
          'chat.work.updated',
          { threadId: thread.id, session: null },
          { chatId: thread.id },
        );
      }
    });
  }

  async getState(tenantId: string, threadId: string): Promise<ChatWorkState> {
    const thread = await this.prisma.chatThread.findFirst({
      where: { id: threadId, tenantId },
      select: { id: true },
    });
    if (!thread) {
      throw new ElsyncError(
        'CHAT_THREAD_NOT_FOUND',
        'Тред чата не найден',
        { id: threadId },
        { status: 404 },
      );
    }
    const job = await this.activeJob(tenantId, threadId);
    if (!job) return { threadId, session: null };
    const totals = await this.worktrees.branchTotals(tenantId, job.id).catch(() => null);
    const preview = await this.previewStatus(tenantId, job.id);
    const session: ChatWorkSession = {
      threadId,
      jobId: job.id,
      branch: job.branch,
      status: job.status,
      filesChanged: totals?.filesChanged ?? 0,
      additions: totals?.additions ?? 0,
      deletions: totals?.deletions ?? 0,
      previewStatus: preview?.status ?? 'stopped',
      previewUrl: preview?.status === 'running' ? (preview.url ?? null) : null,
      previewError: preview?.error ?? null,
    };
    return { threadId, session };
  }

  async emitState(tenantId: string, threadId: string): Promise<void> {
    try {
      const state = await this.getState(tenantId, threadId);
      this.realtime.publish(tenantId, 'chat.work.updated', state, { chatId: threadId });
    } catch (error) {
      this.logger.warn(`chat.work.updated ${threadId}: ${describeError(error)}`);
    }
  }

  private async previewStatus(tenantId: string, jobId: string): Promise<PreviewStatus | null> {
    if (!this.preview) return null;
    return this.preview.getStatus(tenantId, jobId).catch(() => null);
  }

  /** Открытая задача `CHAT_WORK` треда с живым worktree. */
  private async activeJob(
    tenantId: string,
    threadId: string,
  ): Promise<{ id: string; status: AgentJobStatus; path: string; branch: string } | null> {
    const thread = await this.prisma.chatThread.findFirst({
      where: { id: threadId, tenantId },
      select: {
        worktreeJob: {
          select: {
            id: true,
            status: true,
            prompt: true,
            worktree: { select: { path: true, branch: true, status: true } },
          },
        },
      },
    });
    const job = thread?.worktreeJob;
    if (!job?.worktree) return null;
    if (CLOSED_JOB_STATUSES.has(job.status)) return null;
    if (job.worktree.status === 'MERGED' || job.worktree.status === 'DISCARDED') return null;
    const prompt = AgentPromptSchema.safeParse(job.prompt);
    if (!prompt.success || prompt.data.kind !== 'CHAT_WORK') return null;
    return {
      id: job.id,
      status: job.status,
      path: job.worktree.path,
      branch: job.worktree.branch,
    };
  }
}
