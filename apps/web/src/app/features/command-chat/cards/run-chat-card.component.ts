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
import type { RunStatus } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { RealtimeService } from '../../../core/realtime.service';

interface RunCardState {
  workflowId: string;
  status: RunStatus;
  done: number;
  failed: number;
  total: number | null;
}

/**
 * Карточка запуска в ленте пульта (`ChatCard { type: 'run' }`, §16.3, V3-11): живой прогресс по
 * `workflow.run.progress` и кнопка открытия графа сценария рядом с лентой.
 */
@Component({
  selector: 'els-run-chat-card',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3 text-xs"
      data-testid="run-card"
      [attr.data-run-id]="workflowRunId()"
    >
      @if (state(); as s) {
        <div class="flex flex-wrap items-center gap-2">
          <span aria-hidden="true">▶</span>
          <span class="font-semibold">{{ 'RUN_CARD.TITLE' | translate }}</span>
          <span class="font-mono text-[10px] text-[var(--el-text-muted)]">{{
            workflowRunId().slice(0, 8)
          }}</span>
          <span
            class="ml-auto rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px]"
            data-testid="run-card-status"
            >{{ 'RUN_STATUS.' + s.status | translate }}</span
          >
        </div>
        <div
          class="mt-2 h-2 overflow-hidden rounded-full bg-[var(--el-bg-canvas)]"
          role="progressbar"
          [attr.aria-valuenow]="percent()"
          aria-valuemin="0"
          aria-valuemax="100"
          data-testid="run-card-progress"
        >
          <div
            class="h-full bg-[var(--el-accent)] transition-[width]"
            [class.bg-[var(--el-danger)]]="s.failed > 0"
            [style.width.%]="percent()"
          ></div>
        </div>
        <div class="mt-1 flex items-center justify-between text-[11px] text-[var(--el-text-muted)]">
          <span data-testid="run-card-counts">
            {{ s.done }} / {{ s.total ?? '—' }}
            @if (s.failed > 0) {
              · {{ 'RUN_CARD.FAILED' | translate: { count: s.failed } }}
            }
          </span>
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-accent)] px-2 py-0.5 text-[var(--el-accent)]"
            data-testid="run-card-show-graph"
            (click)="showGraph.emit(s.workflowId)"
          >
            {{ 'WORKFLOW_CARD.SHOW_GRAPH' | translate }}
          </button>
        </div>
      } @else if (failed()) {
        <span class="text-[var(--el-text-muted)]">{{ 'RUN_CARD.NOT_FOUND' | translate }}</span>
      } @else {
        <span class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</span>
      }
    </div>
  `,
})
export class RunChatCardComponent {
  private readonly api = inject(ApiService);

  readonly workflowRunId = input.required<string>();
  readonly showGraph = output<string>();

  readonly state = signal<RunCardState | null>(null);
  readonly failed = signal(false);
  readonly percent = computed(() => {
    const s = this.state();
    if (!s?.total) return 0;
    return Math.min(100, Math.round(((s.done + s.failed) / s.total) * 100));
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    effect(() => void this.load(this.workflowRunId()));
    const realtime = inject(RealtimeService);
    realtime
      .on('workflow.run.progress')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((p) => {
        const s = this.state();
        if (!s || p.workflowRunId !== this.workflowRunId()) return;
        this.state.set({
          ...s,
          status: p.status,
          done: p.itemsDone,
          failed: p.itemsFailed,
          total: p.itemsTotal,
        });
      });
    realtime
      .on('workflow.run.finished')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((ev) => {
        const s = this.state();
        if (s && ev.workflowRunId === this.workflowRunId())
          this.state.set({ ...s, status: ev.status });
      });
  }

  private async load(runId: string): Promise<void> {
    this.failed.set(false);
    try {
      const run = await this.api.getRun(runId);
      if (runId !== this.workflowRunId()) return;
      this.state.set({
        workflowId: run.routineId,
        status: run.status,
        done: run.itemsDone,
        failed: run.itemsFailed,
        total: run.itemsTotal,
      });
    } catch {
      this.failed.set(true);
    }
  }
}
