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
import { RouterLink } from '@angular/router';
import type { RealtimeRoom, RunStatus, WorkflowDetail, WorkflowRunProgress } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { RunStepLogComponent } from '../workflows/run-step-log.component';
import { WorkflowCanvasComponent } from '../workflows/workflow-canvas.component';
import { WorkflowActionsService } from './workflow-actions.service';

/**
 * Вторичный холст пульта (§16.5, V3-10): граф сценария справа от ленты (50/50 на десктопе,
 * полноэкранный лист < 768 px), компактный журнал шагов последнего запуска и живая подписка на
 * комнату `workflow:<id>`. Грузится только через `@defer` — `@foblex/flow` не в начальном бандле.
 */
@Component({
  selector: 'els-workflow-graph-drawer',
  imports: [RouterLink, TranslatePipe, WorkflowCanvasComponent, RunStepLogComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full' },
  template: `
    <aside
      class="flex h-full flex-col bg-[var(--el-bg-surface)] text-[var(--el-text)]"
      [attr.aria-label]="'GRAPH_DRAWER.LABEL' | translate"
      data-testid="workflow-graph-drawer"
      [attr.data-workflow-id]="workflowId()"
    >
      <header
        class="flex flex-wrap items-center gap-2 border-b border-[var(--el-border)] px-3 py-2 text-xs"
      >
        <span class="min-w-0 truncate font-semibold" data-testid="graph-drawer-name">{{
          detail()?.workflow?.name ?? ('COMMON.LOADING' | translate)
        }}</span>
        @if (detail(); as d) {
          <span
            class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px] text-[var(--el-text-muted)]"
            >{{ 'STATUS.' + d.workflow.status | translate }}</span
          >
          <label class="inline-flex cursor-pointer items-center gap-1">
            <input
              type="checkbox"
              class="accent-[var(--el-accent)]"
              data-testid="graph-drawer-enabled"
              [checked]="d.workflow.enabled"
              [disabled]="busy()"
              (change)="toggleEnabled($event)"
            />
            <span class="text-[var(--el-text-muted)]">{{
              'WORKFLOW_CARD.ENABLED' | translate
            }}</span>
          </label>
        }
        <div class="ml-auto flex items-center gap-1">
          <button
            type="button"
            class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2 py-1 font-medium text-white disabled:opacity-50"
            data-testid="graph-drawer-run"
            [disabled]="busy() || !detail()?.workflow?.enabled"
            [attr.aria-label]="'WORKFLOW_CARD.RUN' | translate"
            (click)="run()"
          >
            ▶
          </button>
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] px-2 py-1 hover:border-[var(--el-accent)] disabled:opacity-50"
            data-testid="graph-drawer-clone"
            [disabled]="busy()"
            [attr.aria-label]="'WORKFLOW_CARD.CLONE' | translate"
            (click)="clone()"
          >
            ⧉
          </button>
          <a
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] px-2 py-1 text-[var(--el-text)] no-underline hover:border-[var(--el-accent)]"
            data-testid="graph-drawer-fullscreen"
            [routerLink]="['/workflows', workflowId()]"
            [attr.aria-label]="'WORKFLOW_CARD.OPEN_CANVAS' | translate"
            [title]="'WORKFLOW_CARD.OPEN_CANVAS' | translate"
            >⤢</a
          >
          <button
            type="button"
            class="rounded-[var(--el-radius)] px-2 py-1 text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
            data-testid="graph-drawer-close"
            [attr.aria-label]="'GRAPH_DRAWER.CLOSE' | translate"
            (click)="closed.emit()"
          >
            ✕
          </button>
        </div>
      </header>

      @if (progress(); as p) {
        <div
          class="border-b border-[var(--el-border)] px-3 py-1.5 text-[11px]"
          data-testid="graph-drawer-progress"
        >
          {{ 'RUN_STATUS.' + p.status | translate }} · {{ p.itemsDone }} / {{ p.itemsTotal ?? '—' }}
        </div>
      }

      <div class="relative min-h-[12rem] flex-1 overflow-hidden">
        @if (graph(); as g) {
          <els-workflow-canvas [graph]="g" [runProgress]="progress()" [nodes]="store.nodes()" />
        } @else if (loadError()) {
          <p class="p-3 text-xs text-[var(--el-danger)]" role="alert">
            {{ 'GRAPH_DRAWER.LOAD_ERROR' | translate }}
          </p>
        }
      </div>

      @if (graph(); as g) {
        @if (runId(); as id) {
          <div
            class="h-44 shrink-0 overflow-y-auto border-t border-[var(--el-border)]"
            data-testid="graph-drawer-run-log"
          >
            <els-run-step-log [runId]="id" [graph]="g" [runStatus]="runStatus()" />
          </div>
        }
      }
    </aside>
  `,
})
export class WorkflowGraphDrawerComponent {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly actions = inject(WorkflowActionsService);
  readonly store = inject(ShellStoreService);

  readonly workflowId = input.required<string>();
  readonly closed = output();
  /** Клон создан — пульт показывает его карточку. */
  readonly cloned = output<string>();

  readonly detail = signal<WorkflowDetail | null>(null);
  readonly loadError = signal(false);
  readonly busy = signal(false);
  readonly runId = signal<string | null>(null);
  readonly runStatus = signal<RunStatus | null>(null);
  readonly progress = signal<WorkflowRunProgress | null>(null);
  readonly graph = computed(() => {
    const d = this.detail();
    return (d?.draftVersion ?? d?.publishedVersion)?.graph ?? null;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);

    effect((onCleanup) => {
      const id = this.workflowId();
      this.runId.set(null);
      this.runStatus.set(null);
      this.progress.set(null);
      void this.load(id);
      const release = this.realtime.joinRoom(`workflow:${id}` as RealtimeRoom);
      onCleanup(() => release());
    });

    this.realtime
      .on('workflow.updated')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((ev) => {
        if (ev.workflowId === this.workflowId()) void this.load(ev.workflowId);
      });
    for (const type of ['workflow.run.queued', 'workflow.run.started'] as const) {
      this.realtime
        .on(type)
        .pipe(takeUntilDestroyed(destroyRef))
        .subscribe((ev) => {
          if (ev.workflowId !== this.workflowId()) return;
          if (this.runId() !== ev.workflowRunId) this.progress.set(null);
          this.runId.set(ev.workflowRunId);
          this.runStatus.set(ev.status);
        });
    }
    this.realtime
      .on('workflow.run.progress')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((ev) => {
        if (ev.workflowRunId !== this.runId()) return;
        this.progress.set(ev);
        this.runStatus.set(ev.status);
      });
    this.realtime
      .on('workflow.run.finished')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((ev) => {
        if (ev.workflowId !== this.workflowId()) return;
        this.runId.set(ev.workflowRunId);
        this.runStatus.set(ev.status);
      });
  }

  async toggleEnabled(event: Event): Promise<void> {
    const d = this.detail();
    if (!d) return;
    const enabled = (event.target as HTMLInputElement | null)?.checked ?? !d.workflow.enabled;
    this.busy.set(true);
    const updated = await this.actions.setEnabled(d.workflow.id, enabled);
    this.detail.set({ ...d, workflow: updated ?? { ...d.workflow } });
    this.busy.set(false);
  }

  async run(): Promise<void> {
    this.busy.set(true);
    const run = await this.actions.run(this.workflowId());
    if (run) {
      if (this.runId() !== run.id) this.progress.set(null);
      this.runId.set(run.id);
      this.runStatus.set(run.status);
    }
    this.busy.set(false);
  }

  async clone(): Promise<void> {
    this.busy.set(true);
    const res = await this.actions.clone(this.workflowId());
    if (res) this.cloned.emit(res.workflow.id);
    this.busy.set(false);
  }

  private async load(workflowId: string): Promise<void> {
    try {
      const detail = await this.api.getWorkflow(workflowId);
      if (workflowId !== this.workflowId()) return;
      this.detail.set(detail);
      this.loadError.set(false);
      if (!this.runId()) {
        const [last] = await this.api.listWorkflowRuns(workflowId, { limit: 1 });
        if (last && !this.runId() && workflowId === this.workflowId()) {
          this.runId.set(last.id);
          this.runStatus.set(last.status);
        }
      }
    } catch {
      this.loadError.set(true);
    }
  }
}
