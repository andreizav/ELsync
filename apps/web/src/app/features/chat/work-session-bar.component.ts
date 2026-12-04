import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { ChatWorkSession, PublishStage, RealtimeRoom } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/api-error';
import { RealtimeService } from '../../core/realtime.service';
import { ShellStoreService } from '../../core/shell-store.service';

/**
 * Плашка WORK-сессии треда над композером: ветка `feat/chat-*` с правками агента, дифф,
 * превью ветки онлайн, «Опубликовать в main» (гейты → merge, ветка удаляется) и отмена ветки.
 */
@Component({
  selector: 'els-work-session-bar',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let s = session();
    <div
      class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[var(--el-radius)] border border-[var(--el-danger)]/60 bg-[var(--el-bg-surface)] px-3 py-2 text-xs"
      data-testid="work-session-bar"
      [attr.data-status]="s.status"
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <svg
          viewBox="0 0 24 24"
          class="h-3.5 w-3.5 shrink-0 text-[var(--el-danger)]"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <circle cx="6" cy="5" r="2" />
          <circle cx="6" cy="19" r="2" />
          <circle cx="18" cy="7" r="2" />
          <path d="M6 7v10M18 9c0 5-6 4-11 8" />
        </svg>
        <span class="truncate font-mono text-[var(--el-text)]" data-testid="work-branch">{{
          s.branch
        }}</span>
      </span>

      <span class="text-[var(--el-text-muted)]" data-testid="work-diff">
        @if (s.filesChanged > 0) {
          {{ 'CHAT.WORK.FILES' | translate: { count: s.filesChanged } }}
          <span class="text-[var(--el-success)]">+{{ s.additions }}</span>
          <span class="text-[var(--el-danger)]">−{{ s.deletions }}</span>
        } @else {
          {{ 'CHAT.WORK.NO_CHANGES' | translate }}
        }
      </span>

      <span class="text-[var(--el-text-muted)]" data-testid="work-state">
        {{ stateKey() | translate }}
      </span>

      <span class="ml-auto flex flex-wrap items-center gap-1.5">
        @if (s.previewUrl) {
          <a
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] px-2 py-1 text-[var(--el-text)] no-underline hover:border-[var(--el-accent)]"
            data-testid="work-preview"
            target="_blank"
            rel="noopener"
            [href]="s.previewUrl"
          >
            {{ 'CHAT.WORK.PREVIEW' | translate }} ↗
          </a>
        } @else if (s.previewStatus === 'building' || s.previewStatus === 'starting') {
          <span class="text-[var(--el-text-muted)]" data-testid="work-preview-building">{{
            'CHAT.WORK.PREVIEW_BUILDING' | translate
          }}</span>
        } @else if (s.previewStatus === 'failed') {
          <span
            class="text-[var(--el-danger)]"
            data-testid="work-preview-failed"
            [attr.title]="s.previewError"
            >{{ 'CHAT.WORK.PREVIEW_FAILED' | translate }}</span
          >
        }
        <button
          type="button"
          class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1 font-medium text-white hover:brightness-110 disabled:opacity-50"
          data-testid="work-publish"
          [disabled]="!canPublish()"
          [attr.title]="'CHAT.WORK.PUBLISH_HINT' | translate"
          (click)="publish()"
        >
          {{ (busy() === 'publish' ? 'CHAT.WORK.PUBLISHING' : 'CHAT.WORK.PUBLISH') | translate }}
        </button>
        <button
          type="button"
          class="rounded-[var(--el-radius)] border px-2 py-1 disabled:opacity-50"
          [class.border-[var(--el-danger)]]="confirmDiscard()"
          [class.text-[var(--el-danger)]]="confirmDiscard()"
          [class.border-[var(--el-border)]]="!confirmDiscard()"
          [class.text-[var(--el-text-muted)]]="!confirmDiscard()"
          data-testid="work-discard"
          [disabled]="busy() !== null || running()"
          (click)="discard()"
        >
          {{ (confirmDiscard() ? 'CHAT.WORK.DISCARD_CONFIRM' : 'CHAT.WORK.DISCARD') | translate }}
        </button>
      </span>

      @if (busy() === 'publish' && stages().length > 0) {
        <ol class="flex w-full flex-wrap gap-2 text-[11px]" data-testid="work-publish-stages">
          @for (st of stages(); track st.stage) {
            <li [class.text-[var(--el-success)]]="st.ok" [class.text-[var(--el-danger)]]="!st.ok">
              {{ st.ok ? '✓' : '✗' }} {{ 'JOB.STAGE.' + st.stage | translate }}
            </li>
          }
        </ol>
      }
    </div>
  `,
})
export class WorkSessionBarComponent {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly session = input.required<ChatWorkSession>();
  /** Ветка закрыта (влита в main или отменена) — родитель убирает плашку. */
  readonly closed = output<'published' | 'discarded'>();

  readonly busy = signal<'publish' | 'discard' | null>(null);
  readonly confirmDiscard = signal(false);
  readonly stages = signal<Array<{ stage: PublishStage; ok: boolean }>>([]);

  /** Агент ещё правит ветку — публиковать и отменять рано. */
  readonly running = computed(() => {
    const status = this.session().status;
    return status === 'RUNNING' || status === 'PREPARING' || status === 'QUEUED';
  });
  readonly canPublish = computed(
    () => this.busy() === null && !this.running() && this.session().filesChanged > 0,
  );
  readonly stateKey = computed(() => {
    if (this.busy() === 'publish') return 'CHAT.WORK.STATE_PUBLISHING';
    if (this.running()) return 'CHAT.WORK.STATE_RUNNING';
    if (this.session().status === 'FAILED') return 'CHAT.WORK.STATE_FAILED';
    return 'CHAT.WORK.STATE_READY';
  });

  constructor() {
    effect((onCleanup) => {
      const release = this.realtime.joinRoom(`job:${this.session().jobId}` as RealtimeRoom);
      onCleanup(() => release());
    });
    this.realtime
      .on('agent.publish.progress')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ jobId, stage, ok }) => {
        if (jobId !== this.session().jobId || stage === 'done') return;
        this.stages.update((prev) => [...prev.filter((p) => p.stage !== stage), { stage, ok }]);
      });
  }

  async publish(): Promise<void> {
    if (!this.canPublish()) return;
    this.busy.set('publish');
    this.stages.set([]);
    this.confirmDiscard.set(false);
    try {
      await this.api.publishJob(this.session().jobId);
      this.store.notify(this.translate.instant('CHAT.WORK.PUBLISHED_TOAST'), 'info');
      this.closed.emit('published');
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    } finally {
      this.busy.set(null);
    }
  }

  async discard(): Promise<void> {
    if (this.busy() !== null) return;
    if (!this.confirmDiscard()) {
      this.confirmDiscard.set(true);
      return;
    }
    this.busy.set('discard');
    try {
      await this.api.discardJob(this.session().jobId);
      this.store.notify(this.translate.instant('CHAT.WORK.DISCARDED_TOAST'), 'info');
      this.closed.emit('discarded');
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    } finally {
      this.busy.set(null);
      this.confirmDiscard.set(false);
    }
  }
}
