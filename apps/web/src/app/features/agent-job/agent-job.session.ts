import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type {
  AgentGatesResult,
  AgentJobStatus,
  AgentJobView,
  AgentMessage,
  PublishStage,
  RealtimeRoom,
  UserInputAnswer,
  UserInputRequest,
  WorktreeDiff,
} from '@elsync/shared';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';

export interface PublishStageEvent {
  stage: PublishStage;
  ok: boolean;
  message?: string;
}

const TERMINAL: readonly AgentJobStatus[] = ['PUBLISHED', 'FAILED', 'DISCARDED'];

function errorText(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const body = (error as { error?: { error?: { message?: unknown } } }).error?.error;
    if (typeof body?.message === 'string') return body.message;
    if (error instanceof Error) return error.message;
  }
  return String(error);
}

/**
 * Состояние одной агентской задачи (§10.1): задача, лента, открытые карточки, гейты, дифф и
 * стадии публикации. Живёт в провайдерах компонента; события — из комнаты `job:<id>` (§9).
 */
@Injectable()
export class AgentJobSession {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly destroyRef = inject(DestroyRef);

  readonly job = signal<AgentJobView | null>(null);
  readonly messages = signal<AgentMessage[]>([]);
  readonly requests = signal<UserInputRequest[]>([]);
  readonly gates = signal<AgentGatesResult | null>(null);
  readonly diff = signal<WorktreeDiff | null>(null);
  readonly publishStages = signal<PublishStageEvent[]>([]);
  readonly previewUrl = signal<string | null>(null);
  readonly busy = signal<'gates' | 'rebase' | 'publish' | 'discard' | 'send' | null>(null);
  readonly error = signal<string | null>(null);

  readonly status = computed(() => this.job()?.status ?? null);
  readonly terminal = computed(() => {
    const status = this.status();
    return status !== null && TERMINAL.includes(status);
  });
  readonly pendingRequests = computed(() => this.requests().filter((r) => r.status === 'PENDING'));
  readonly gatesOk = computed(() => {
    const gates = this.gates();
    return (
      gates !== null && gates.build.ok && gates.typecheck.ok && gates.test.ok && gates.allowlist.ok
    );
  });

  private jobId: string | null = null;
  private releaseRoom: (() => void) | null = null;

  constructor() {
    this.realtime
      .on('agent.job.status')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((event) => {
        if (event.jobId !== this.jobId) return;
        this.job.update((job) => (job ? { ...job, status: event.status } : job));
        if (event.previewUrl) this.previewUrl.set(event.previewUrl);
      });
    this.realtime
      .on('agent.message')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((message) => {
        if (message.jobId === this.jobId) this.appendMessage(message);
      });
    this.realtime
      .on('agent.input_request')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((request) => {
        if (request.jobId === this.jobId) this.upsertRequest(request);
      });
    this.realtime
      .on('agent.gates.result')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (result.jobId === this.jobId) this.gates.set(result);
      });
    this.realtime
      .on('agent.publish.progress')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((event) => {
        if (event.jobId !== this.jobId) return;
        const entry: PublishStageEvent = { stage: event.stage, ok: event.ok };
        if (event.message !== undefined) entry.message = event.message;
        this.publishStages.update((stages) => [
          ...stages.filter((s) => s.stage !== event.stage),
          entry,
        ]);
      });
    this.destroyRef.onDestroy(() => this.releaseRoom?.());
  }

  async open(jobId: string): Promise<void> {
    if (this.jobId === jobId) return;
    this.releaseRoom?.();
    this.jobId = jobId;
    this.messages.set([]);
    this.requests.set([]);
    this.gates.set(null);
    this.diff.set(null);
    this.publishStages.set([]);
    this.error.set(null);
    this.releaseRoom = this.realtime.joinRoom(`job:${jobId}` as RealtimeRoom);
    try {
      const [job, messages, requests] = await Promise.all([
        this.api.getAgentJob(jobId),
        this.api.listAgentMessages(jobId),
        this.api.listUserInputRequests({ jobId, status: 'PENDING' }),
      ]);
      if (this.jobId !== jobId) return;
      this.job.set(job);
      for (const message of messages) this.appendMessage(message);
      for (const request of requests) this.upsertRequest(request);
      if (job.status === 'READY_FOR_REVIEW' && job.worktreeId) {
        void this.loadDiff();
      }
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  async refreshJob(): Promise<void> {
    if (!this.jobId) return;
    this.job.set(await this.api.getAgentJob(this.jobId));
  }

  async send(text: string, inputMode: 'text' | 'voice', nodeId?: string): Promise<boolean> {
    const jobId = this.jobId;
    if (!jobId || !text.trim()) return false;
    return this.run('send', async () => {
      const message = await this.api.postAgentMessage(jobId, {
        text: text.trim(),
        inputMode,
        ...(nodeId && { nodeId }),
      });
      this.appendMessage(message);
    });
  }

  async answer(
    request: UserInputRequest,
    answer: Omit<UserInputAnswer, 'requestId'>,
  ): Promise<boolean> {
    return this.run(null, async () => {
      this.upsertRequest(
        await this.api.answerUserInput(request.id, { requestId: request.id, ...answer }),
      );
    });
  }

  /** Значение секрета не хранится в клиенте дольше вызова. */
  async submitSecret(request: UserInputRequest, value: string): Promise<boolean> {
    return this.run(null, async () => {
      await this.api.submitUserInputSecret(request.id, value);
      this.upsertRequest({ ...request, status: 'ANSWERED' });
    });
  }

  async approveNode(nodeId: string): Promise<boolean> {
    const jobId = this.jobId;
    if (!jobId) return false;
    // Флаг approved живёт в графе: холст обновится событием workflow.graph.updated.
    return this.run(null, async () => {
      await this.api.approveNode(jobId, nodeId);
    });
  }

  async runGates(): Promise<boolean> {
    const jobId = this.jobId;
    if (!jobId) return false;
    return this.run('gates', async () => {
      this.gates.set(await this.api.runGates(jobId));
      this.diff.set(await this.api.getJobDiff(jobId));
    });
  }

  async rebase(): Promise<boolean> {
    const jobId = this.jobId;
    if (!jobId) return false;
    return this.run('rebase', async () => {
      const res = await this.api.rebaseJob(jobId);
      this.gates.set(res.gates);
      this.diff.set(await this.api.getJobDiff(jobId));
    });
  }

  async loadDiff(): Promise<void> {
    if (!this.jobId) return;
    try {
      this.diff.set(await this.api.getJobDiff(this.jobId));
    } catch (error) {
      this.error.set(errorText(error));
    }
  }

  async publish(): Promise<boolean> {
    const jobId = this.jobId;
    if (!jobId) return false;
    this.publishStages.set([]);
    return this.run('publish', async () => {
      await this.api.publishJob(jobId);
      await this.refreshJob();
    });
  }

  async discard(): Promise<boolean> {
    const jobId = this.jobId;
    if (!jobId) return false;
    return this.run('discard', async () => {
      await this.api.discardJob(jobId);
      await this.refreshJob();
    });
  }

  private async run(
    kind: 'gates' | 'rebase' | 'publish' | 'discard' | 'send' | null,
    action: () => Promise<void>,
  ): Promise<boolean> {
    if (kind) this.busy.set(kind);
    this.error.set(null);
    try {
      await action();
      return true;
    } catch (error) {
      this.error.set(errorText(error));
      return false;
    } finally {
      if (kind) this.busy.set(null);
    }
  }

  private appendMessage(message: AgentMessage): void {
    this.messages.update((list) =>
      list.some((m) => m.id === message.id) ? list : [...list, message],
    );
  }

  private upsertRequest(request: UserInputRequest): void {
    this.requests.update((list) => {
      const rest = list.filter((r) => r.id !== request.id);
      return request.status === 'PENDING' ? [...rest, request] : rest;
    });
  }
}

/** Текст сообщения ленты из `content` любой формы (text / tool_use / стадия / алерт). */
export function messageText(message: AgentMessage): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (typeof content !== 'object' || content === null) return '';
  const c = content as Record<string, unknown>;
  if (typeof c['text'] === 'string') return c['text'];
  if (c['type'] === 'tool_use' && typeof c['name'] === 'string') return `⚙ ${c['name']}`;
  if (typeof c['stage'] === 'string') {
    return typeof c['message'] === 'string' ? `[${c['stage']}] ${c['message']}` : `[${c['stage']}]`;
  }
  if (typeof c['title'] === 'string') {
    return typeof c['message'] === 'string' ? `${c['title']}: ${c['message']}` : c['title'];
  }
  return JSON.stringify(content);
}
