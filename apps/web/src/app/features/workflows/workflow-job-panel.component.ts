import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core';
import type { GraphNodeV3, LifecycleStatus, WorkflowGraph } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ShellStoreService } from '../../core/shell-store.service';
import { AgentJobFeedComponent } from '../agent-job/agent-job-feed.component';
import { AgentJobSession } from '../agent-job/agent-job.session';
import { JobPublishPanelComponent } from '../agent-job/job-publish-panel.component';

/**
 * Агентская задача сценария в рабочей области (§14.3): экран сборки (лента агента, карточки) и
 * Этап 2 — DEMO: чат правок выбранного узла (`nodeId`, та же сессия CLI), Done по узлам,
 * гейты и публикация с прогрессом стадий. Граф на холсте обновляется по `workflow.graph.updated`.
 */
@Component({
  selector: 'els-workflow-job-panel',
  imports: [TranslatePipe, AgentJobFeedComponent, JobPublishPanelComponent],
  providers: [AgentJobSession],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <aside
      class="flex w-96 shrink-0 flex-col gap-3 overflow-hidden border-l border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3 text-xs"
      [attr.aria-label]="'JOB.PANEL_TITLE' | translate"
      data-testid="workflow-job-panel"
    >
      <header class="flex flex-wrap items-center gap-2">
        <h2 class="text-sm font-semibold">
          {{ (reviewStage() ? 'JOB.STAGE_DEMO' : 'JOB.STAGE_BUILD') | translate }}
        </h2>
        @if (session.status(); as status) {
          <span
            class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px]"
            data-testid="job-status"
          >
            {{ 'JOB.STATUS.' + status | translate }}
          </span>
        }
        @if (session.previewUrl(); as url) {
          <a class="text-[var(--el-accent)] underline" [href]="url" target="_blank" rel="noopener">
            {{ 'JOB.PREVIEW_LINK' | translate }}
          </a>
        }
      </header>

      @if (reviewStage()) {
        <p class="text-[var(--el-text-muted)]">
          {{
            'JOB.APPROVED_COUNT' | translate: { done: approvedCount(), total: demoNodes().length }
          }}
        </p>
      }

      @if (selectedNode(); as node) {
        <div
          class="flex items-center justify-between gap-2 rounded-[var(--el-radius)] border border-[var(--el-border)] p-2"
        >
          <span class="min-w-0 truncate font-semibold">{{
            'JOB.NODE_CHAT' | translate: { label: node.label }
          }}</span>
          @if (reviewStage() && node.status === 'DEMO') {
            @if (node.approved) {
              <span class="text-[var(--el-success)]" data-testid="node-approved"
                >✓ {{ 'JOB.NODE_DONE' | translate }}</span
              >
            } @else {
              <button
                type="button"
                class="els-btn-primary"
                data-testid="node-done"
                (click)="approve(node.id)"
              >
                {{ 'JOB.DONE_BUTTON' | translate }}
              </button>
            }
          }
        </div>
      }

      <div class="min-h-0 flex-1">
        <els-agent-job-feed [nodeId]="selectedNode()?.id ?? null" />
      </div>

      @if (reviewStage()) {
        <els-job-publish-panel [nodesApproved]="allApproved()" />
      }
    </aside>
  `,
})
export class WorkflowJobPanelComponent {
  readonly session = inject(AgentJobSession);
  private readonly store = inject(ShellStoreService);
  readonly jobId = input.required<string>();
  readonly workflowId = input.required<string>();
  readonly graph = input.required<WorkflowGraph>();
  readonly workflowStatus = input.required<LifecycleStatus>();
  readonly selectedNode = input<GraphNodeV3 | null>(null);

  readonly demoNodes = computed(() => this.graph().nodes.filter((n) => n.status === 'DEMO'));
  readonly approvedCount = computed(() => this.demoNodes().filter((n) => n.approved).length);
  readonly allApproved = computed(() => this.demoNodes().every((n) => n.approved));
  /** Этап 2: агент закончил сборку, сценарий в DEMO. */
  readonly reviewStage = computed(() => {
    const status = this.session.status();
    return (
      status === 'READY_FOR_REVIEW' ||
      status === 'PUBLISHING' ||
      status === 'PUBLISHED' ||
      this.workflowStatus() === 'DEMO'
    );
  });

  constructor() {
    effect(() => {
      void this.session.open(this.jobId());
    });
    // Опубликовано/отменено: сервер отвязывает задачу от сценария — панель уходит после перечитывания.
    effect(() => {
      if (this.session.terminal()) void this.store.loadWorkflow(this.workflowId());
    });
  }

  /** Флаг approved хранится в графе версии — перечитываем сценарий, чтобы холст его показал. */
  async approve(nodeId: string): Promise<void> {
    if (await this.session.approveNode(nodeId)) await this.store.loadWorkflow(this.workflowId());
  }
}
