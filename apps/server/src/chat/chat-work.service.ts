import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import {
  AgentPromptSchema,
  type AgentJobStatus,
  type ChatCard,
  type ChatThread,
  type ChatWorkSession,
  type ChatWorkState,
  type PreviewStatus,
} from '@elsync/shared';
import { ElsyncError } from '../common/elsync-error.js';
import { describeError } from '../common/timeout.js';
import { PrismaService } from '../database/prisma.service.js';
import { PreviewInstanceManager } from '../preview/preview-instance.manager.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { WorktreeService } from '../worktrees/worktree.service.js';

/** Статусы задачи, при которых ветка закрыта: следующая правка откроет новую. */
const CLOSED_JOB_STATUSES: ReadonlySet<AgentJobStatus> = new Set(['PUBLISHED', 'DISCARDED']);

/** Ветка `feat/chat-<slug>`: латиница из запроса или `work-<время>` (запросы обычно по-русски). */
export function workSlugHint(text: string, now: Date = new Date()): string {
  const ascii = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter((word) => word.length > 1)
    .slice(0, 5)
    .join('-');
  if (ascii.length >= 3) return ascii;
  const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, '');
  return `work-${stamp}`;
}

/** Первая строка запроса — сообщение коммита хода. */
export function workCommitMessage(text: string): string {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  const short = line.length > 72 ? `${line.slice(0, 69)}…` : line;
  return `chat(work): ${short || 'правки агента'}`;
}

export interface WorkTurnSession {
  jobId: string;
  worktreePath: string;
  branch: string;
}

/**
 * Режим `/work` чата: каждая WORK-сессия треда — отдельная ветка `feat/chat-*` в git worktree
 * (задача `CHAT_WORK`). CLI-агент правит файлы только там; после ответа правки коммитятся,
 * поднимается превью ветки. В `main` изменения попадают только публикацией (гейты + merge
 * `--no-ff`, ветка удаляется); отмена удаляет ветку. Следующая правка открывает новую ветку.
 */
@Injectable()
export class ChatWorkService implements OnModuleInit {
  private readonly logger = new Logger(ChatWorkService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly worktrees: WorktreeService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly preview?: PreviewInstanceManager | null,
  ) {}

  onModuleInit(): void {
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

  /** Открытая ветка треда или новая: worktree от `main`, задача `CHAT_WORK`, зависимости. */
  async ensureSession(
    tenantId: string,
    thread: ChatThread,
    promptText: string,
  ): Promise<WorkTurnSession> {
    if (thread.target.type !== 'cli') {
      throw new ElsyncError(
        'CHAT_WORK_TARGET_INVALID',
        'Режим /work доступен только с CLI-агентом',
        { targetType: thread.target.type },
        { status: 409 },
      );
    }
    const active = await this.activeJob(tenantId, thread.id);
    if (active) {
      await this.prisma.agentJob.update({
        where: { id: active.id },
        data: { status: 'RUNNING', finishedAt: null },
      });
      this.emitStateSoon(tenantId, thread.id);
      return { jobId: active.id, worktreePath: active.path, branch: active.branch };
    }

    const job = await this.worktrees.createWorktreeForJob(
      tenantId,
      {
        kind: 'CHAT_WORK',
        text: promptText.trim().slice(0, 20_000) || 'Правки из чата',
        inputMode: 'text',
        model: {
          agent: thread.target.agent,
          ...(thread.target.modelId && { modelId: thread.target.modelId }),
        },
        chatThreadId: thread.id,
      },
      {
        slugHint: workSlugHint(promptText),
        initialStatus: 'RUNNING',
        initialWorktreeStatus: 'ACTIVE',
      },
    );
    await this.prisma.chatThread.update({
      where: { id: thread.id },
      data: { worktreeJobId: job.id },
    });
    const wt = await this.prisma.worktree.findFirstOrThrow({
      where: { id: job.worktreeId ?? '', tenantId },
      select: { path: true, branch: true },
    });
    this.emitStateSoon(tenantId, thread.id);

    const deps = await this.worktrees.ensureWorktreeDependencies(wt.path);
    if (deps && !deps.ok) {
      // Без зависимостей агент всё равно правит файлы; сборку/превью покажут гейты и статус превью.
      this.logger.warn(
        `CHAT_WORK ${job.id}: pnpm install в worktree не прошёл: ${deps.message ?? ''}`,
      );
    }
    return { jobId: job.id, worktreePath: wt.path, branch: wt.branch };
  }

  /**
   * После ответа агента: коммит правок хода в ветку, статус «готово к проверке», превью ветки
   * (пересборка в фоне). Возвращает карточку правок хода (нет правок — `null`).
   */
  async finishTurn(
    tenantId: string,
    threadId: string,
    session: WorkTurnSession,
    promptText: string,
  ): Promise<ChatCard | null> {
    const snapshot = await this.worktrees.snapshotWorkChanges(
      tenantId,
      session.jobId,
      workCommitMessage(promptText),
    );
    await this.prisma.agentJob.update({
      where: { id: session.jobId },
      data: { status: 'READY_FOR_REVIEW' },
    });
    this.realtime.publish(
      tenantId,
      'agent.job.status',
      { jobId: session.jobId, status: 'READY_FOR_REVIEW' },
      { jobId: session.jobId },
    );
    if (snapshot.turn.filesChanged > 0) this.refreshPreview(tenantId, threadId, session.jobId);
    await this.emitState(tenantId, threadId);
    if (snapshot.turn.filesChanged === 0) return null;
    return {
      type: 'work_change',
      jobId: session.jobId,
      branch: snapshot.branch,
      filesChanged: snapshot.turn.filesChanged,
      additions: snapshot.turn.additions,
      deletions: snapshot.turn.deletions,
    };
  }

  /** Ход не удался до снимка: задача возвращается в «готово к проверке», если ветка уже есть. */
  async abortTurn(tenantId: string, threadId: string, jobId: string): Promise<void> {
    await this.prisma.agentJob
      .update({ where: { id: jobId }, data: { status: 'READY_FOR_REVIEW' } })
      .catch(() => {});
    await this.emitState(tenantId, threadId);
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

  private emitStateSoon(tenantId: string, threadId: string): void {
    void this.emitState(tenantId, threadId);
  }

  /** Превью ветки: первый запуск или перезапуск с пересборкой; итог — событием треда. */
  private refreshPreview(tenantId: string, threadId: string, jobId: string): void {
    const preview = this.preview;
    if (!preview || process.env['ELSYNC_PREVIEW_IN_TESTING'] === '0') return;
    void (async () => {
      try {
        const current = await preview.getStatus(tenantId, jobId);
        const started =
          current.status === 'stopped'
            ? preview.start(tenantId, jobId)
            : preview.restart(tenantId, jobId);
        // Пока идёт сборка — показать «собирается».
        setTimeout(() => this.emitStateSoon(tenantId, threadId), 200);
        await started;
      } catch (error) {
        this.logger.warn(`Превью ветки ${jobId} не запущено: ${describeError(error)}`);
      } finally {
        await this.emitState(tenantId, threadId);
      }
    })();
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
