import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import type { Workflow, WorkflowRun } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { RealtimeService } from '../../../core/realtime.service';
import { DialogsService } from '../../../dialogs/dialogs.service';
import { WorkflowActionsService } from '../workflow-actions.service';

/**
 * Карточка сценария в ленте пульта (`ChatCard { type: 'workflow' }`, §16.3, V3-10):
 * имя, статус, последний запуск; ▶, вкл/выкл, ⧉, «Показать граф» (выдвижной граф) и ⤢ (холст).
 */
@Component({
  selector: 'els-workflow-chat-card',
  imports: [RouterLink, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3 text-xs"
      data-testid="workflow-card"
      [attr.data-workflow-id]="workflowId()"
    >
      @if (workflow(); as w) {
        <div class="flex flex-wrap items-center gap-2">
          <span aria-hidden="true">⛓</span>
          <span class="font-semibold text-[var(--el-text)]" data-testid="workflow-card-name">{{
            w.name
          }}</span>
          <span
            class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px] text-[var(--el-text-muted)]"
            data-testid="workflow-card-status"
            >{{ 'STATUS.' + w.status | translate }}</span
          >
          <label class="ml-auto inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              class="accent-[var(--el-accent)]"
              data-testid="workflow-card-enabled"
              [checked]="w.enabled"
              [disabled]="busy()"
              (change)="toggleEnabled($event)"
            />
            <span class="text-[var(--el-text-muted)]">{{
              (w.enabled ? 'WORKFLOW_CARD.ENABLED' : 'WORKFLOW_CARD.DISABLED') | translate
            }}</span>
          </label>
        </div>
        <p
          class="mt-1 text-[11px] text-[var(--el-text-muted)]"
          data-testid="workflow-card-last-run"
        >
          @if (lastRun(); as run) {
            {{
              'WORKFLOW_CARD.LAST_RUN'
                | translate
                  : {
                      status: ('RUN_STATUS.' + run.status | translate),
                      done: run.itemsDone,
                      total: run.itemsTotal ?? '—',
                    }
            }}
          } @else {
            {{ 'WORKFLOW_CARD.NO_RUNS' | translate }}
          }
        </p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <button
            type="button"
            class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1 font-medium text-white hover:brightness-110 disabled:opacity-50"
            data-testid="workflow-card-run"
            [disabled]="busy() || !w.enabled"
            (click)="run()"
          >
            ▶ {{ 'WORKFLOW_CARD.RUN' | translate }}
          </button>
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] px-2.5 py-1 hover:border-[var(--el-accent)] disabled:opacity-50"
            data-testid="workflow-card-clone"
            [disabled]="busy()"
            (click)="clone()"
          >
            ⧉ {{ 'WORKFLOW_CARD.CLONE' | translate }}
          </button>
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-accent)] px-2.5 py-1 text-[var(--el-accent)] hover:bg-[rgba(47,129,247,0.14)]"
            data-testid="workflow-card-show-graph"
            (click)="showGraph.emit(w.id)"
          >
            {{ 'WORKFLOW_CARD.SHOW_GRAPH' | translate }}
          </button>
          <a
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] px-2.5 py-1 text-[var(--el-text)] no-underline hover:border-[var(--el-accent)]"
            data-testid="workflow-card-fullscreen"
            [routerLink]="['/workflows', w.id]"
            [attr.aria-label]="'WORKFLOW_CARD.OPEN_CANVAS' | translate"
            [title]="'WORKFLOW_CARD.OPEN_CANVAS' | translate"
            >⤢</a
          >
          <button
            type="button"
            class="ml-auto rounded-[var(--el-radius)] border border-[var(--el-border)] px-2.5 py-1 text-[var(--el-danger)] hover:border-[var(--el-danger)] disabled:opacity-50"
            data-testid="workflow-card-delete"
            [disabled]="busy()"
            [attr.aria-label]="'WORKFLOW_CARD.DELETE' | translate"
            [title]="'WORKFLOW_CARD.DELETE' | translate"
            (click)="remove(w)"
          >
            {{ 'TREE.DELETE' | translate }}
          </button>
        </div>
      } @else if (failed()) {
        <span class="text-[var(--el-danger)]" role="alert">{{
          'WORKFLOW_CARD.LOAD_ERROR' | translate
        }}</span>
      } @else {
        <span class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</span>
      }
    </div>
  `,
})
export class WorkflowChatCardComponent {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly actions = inject(WorkflowActionsService);
  private readonly dialogs = inject(DialogsService);

  readonly workflowId = input.required<string>();
  readonly showGraph = output<string>();
  /** Клон создан — лента может показать карточку копии. */
  readonly cloned = output<string>();

  readonly workflow = signal<Workflow | null>(null);
  readonly lastRun = signal<WorkflowRun | null>(null);
  readonly failed = signal(false);
  readonly busy = signal(false);

  constructor() {
    const destroyRef = inject(DestroyRef);
    effect(() => void this.load(this.workflowId()));

    this.realtime
      .on('workflow.updated')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((ev) => {
        const current = this.workflow();
        if (current?.id === ev.workflowId) {
          this.workflow.set({ ...current, status: ev.status, enabled: ev.enabled });
        }
      });
    this.realtime
      .on('workflow.run.finished')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((ev) => {
        if (ev.workflowId === this.workflowId()) void this.loadLastRun(ev.workflowId);
      });
  }

  async toggleEnabled(event: Event): Promise<void> {
    const current = this.workflow();
    if (!current) return;
    const enabled = (event.target as HTMLInputElement | null)?.checked ?? !current.enabled;
    this.busy.set(true);
    const updated = await this.actions.setEnabled(current.id, enabled);
    this.workflow.set(updated ?? { ...current });
    this.busy.set(false);
  }

  async run(): Promise<void> {
    this.busy.set(true);
    const run = await this.actions.run(this.workflowId());
    if (run) this.lastRun.set(run);
    this.busy.set(false);
  }

  async clone(): Promise<void> {
    this.busy.set(true);
    const res = await this.actions.clone(this.workflowId());
    if (res) this.cloned.emit(res.workflow.id);
    this.busy.set(false);
  }

  async remove(workflow: Workflow): Promise<void> {
    await this.dialogs.confirmDeleteWorkflow(workflow.id, workflow.name);
  }

  private async load(workflowId: string): Promise<void> {
    this.failed.set(false);
    try {
      const detail = await this.api.getWorkflow(workflowId);
      if (workflowId !== this.workflowId()) return;
      this.workflow.set(detail.workflow);
      await this.loadLastRun(workflowId);
    } catch {
      this.failed.set(true);
    }
  }

  private async loadLastRun(workflowId: string): Promise<void> {
    try {
      const runs = await this.api.listWorkflowRuns(workflowId, { limit: 1 });
      this.lastRun.set(runs[0] ?? null);
    } catch {
      this.lastRun.set(null);
    }
  }
}
