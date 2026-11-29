import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { PublishStage } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { AgentJobSession } from './agent-job.session';

/** Порядок стадий публикации (§10.6, `PublishStage`). */
const PUBLISH_STAGES: readonly PublishStage[] = [
  'gates',
  'merge',
  'skill',
  'index',
  'restart',
  'cleanup',
  'done',
];

/**
 * Этап публикации (§10.6, §14.3): гейты, дифф-сводка ветки относительно `main`, «Опубликовать»
 * с прогрессом стадий (`agent.publish.progress`) и «Отменить» с подтверждением.
 */
@Component({
  selector: 'els-job-publish-panel',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="flex flex-col gap-2 text-xs" data-testid="publish-panel">
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="els-btn"
          data-testid="run-gates"
          [disabled]="busy()"
          (click)="session.runGates()"
        >
          {{ (session.busy() === 'gates' ? 'JOB.GATES_RUNNING' : 'JOB.RUN_GATES') | translate }}
        </button>
        @if ((session.diff()?.behindMainCount ?? 0) > 0) {
          <span
            class="rounded border border-[var(--el-demo)] px-2 py-0.5 text-[11px] text-[var(--el-demo)]"
            data-testid="behind-main-badge"
          >
            {{ 'JOB.BEHIND_MAIN' | translate: { count: session.diff()?.behindMainCount ?? 0 } }}
          </span>
          <button
            type="button"
            class="els-btn"
            data-testid="rebase-from-main"
            [disabled]="busy()"
            (click)="session.rebase()"
          >
            {{
              (session.busy() === 'rebase' ? 'JOB.REBASING' : 'JOB.REBASE_FROM_MAIN') | translate
            }}
          </button>
        }
        <button
          type="button"
          class="els-btn-primary"
          data-testid="publish-job"
          [disabled]="busy() || !publishAllowed()"
          [title]="publishAllowed() ? '' : (blockedReason() | translate)"
          (click)="session.publish()"
        >
          {{ (session.busy() === 'publish' ? 'JOB.PUBLISHING' : 'JOB.PUBLISH') | translate }}
        </button>
        @if (confirmDiscard()) {
          <span class="text-[var(--el-danger)]">{{ 'JOB.DISCARD_CONFIRM' | translate }}</span>
          <button
            type="button"
            class="els-btn-danger"
            data-testid="discard-confirm"
            (click)="discard()"
          >
            {{ 'JOB.DISCARD_YES' | translate }}
          </button>
          <button type="button" class="els-btn" (click)="confirmDiscard.set(false)">
            {{ 'DIALOGS.CANCEL' | translate }}
          </button>
        } @else {
          <button
            type="button"
            class="els-btn"
            data-testid="discard-job"
            [disabled]="busy()"
            (click)="confirmDiscard.set(true)"
          >
            {{ 'JOB.DISCARD' | translate }}
          </button>
        }
      </div>

      @if (session.gates(); as gates) {
        <ul class="flex flex-wrap gap-2" data-testid="gates-result">
          @for (gate of gateRows(); track gate.name) {
            <li
              [class.text-[var(--el-success)]]="gate.ok"
              [class.text-[var(--el-danger)]]="!gate.ok"
            >
              {{ gate.ok ? '✓' : '✗' }} {{ 'JOB.GATE.' + gate.name | translate }}
            </li>
          }
        </ul>
        @for (violation of gates.allowlist.violations; track violation) {
          <p class="font-mono text-[var(--el-demo)]">⚠ {{ violation }}</p>
        }
      }

      @if (session.diff(); as diff) {
        <details
          open
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] p-2"
          data-testid="diff-summary"
        >
          <summary class="cursor-pointer font-semibold">
            {{ 'JOB.DIFF_TITLE' | translate: { branch: diff.branch, count: diff.files.length } }}
          </summary>
          <ul class="mt-1 font-mono">
            @for (file of diff.files; track file.path) {
              <li [class.text-[var(--el-demo)]]="file.outsideAllowlist">
                {{ file.status[0]?.toUpperCase() }} {{ file.path }}
                <span class="text-[var(--el-success)]">+{{ file.additions }}</span>
                <span class="text-[var(--el-danger)]">−{{ file.deletions }}</span>
              </li>
            }
          </ul>
        </details>
      }

      @if (session.publishStages().length > 0) {
        <ol class="flex flex-wrap gap-2" data-testid="publish-stages">
          @for (stage of stageRows(); track stage.stage) {
            <li [attr.data-stage]="stage.stage" [attr.data-state]="stage.state">
              {{ stage.state === 'ok' ? '✓' : stage.state === 'failed' ? '✗' : '…' }}
              {{ 'JOB.STAGE.' + stage.stage | translate }}
            </li>
          }
        </ol>
      }
      @if (session.error(); as message) {
        <p class="text-[var(--el-danger)]" role="alert">{{ message }}</p>
      }
    </section>
  `,
})
export class JobPublishPanelComponent {
  readonly session = inject(AgentJobSession);
  /** Все узлы DEMO нажаты Done (для рутин); у прочих задач — всегда true. */
  readonly nodesApproved = input(true);
  readonly confirmDiscard = signal(false);

  readonly busy = computed(() => this.session.busy() !== null || this.session.terminal());
  readonly publishAllowed = computed(() => this.nodesApproved() && this.session.gatesOk());
  readonly blockedReason = computed(() =>
    this.nodesApproved() ? 'JOB.BLOCKED_GATES' : 'JOB.BLOCKED_NODES',
  );

  readonly gateRows = computed(() => {
    const gates = this.session.gates();
    if (!gates) return [];
    return [
      { name: 'build', ok: gates.build.ok },
      { name: 'typecheck', ok: gates.typecheck.ok },
      { name: 'test', ok: gates.test.ok },
      { name: 'allowlist', ok: gates.allowlist.ok },
    ];
  });

  readonly stageRows = computed(() => {
    const events = new Map(this.session.publishStages().map((e) => [e.stage, e]));
    return PUBLISH_STAGES.map((stage) => {
      const event = events.get(stage);
      return { stage, state: event ? (event.ok ? 'ok' : 'failed') : 'pending' };
    });
  });

  async discard(): Promise<void> {
    this.confirmDiscard.set(false);
    await this.session.discard();
  }
}
