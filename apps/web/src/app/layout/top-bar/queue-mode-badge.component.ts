import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ProcessRole, WorkersHealth } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';

/**
 * Индикатор Queue Mode (§16.2, V3-12): «main ● · workers N ●». Точка воркеров зелёная при живых
 * исполнителях `workflow_runs`, жёлтая при `degraded` (у main нет воркеров), красная при `down`.
 */
@Component({
  selector: 'els-queue-mode-badge',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (workers(); as w) {
      <span
        class="inline-flex items-center gap-1.5 rounded-full border px-2 py-1 font-mono text-[11px]"
        [class]="
          w.status === 'ok'
            ? 'border-[var(--el-border)] text-[var(--el-text-muted)]'
            : 'border-[var(--el-demo)] text-[var(--el-demo)]'
        "
        role="status"
        [attr.title]="w.message ?? ('QUEUE_MODE.HINT' | translate)"
        [attr.aria-label]="
          'QUEUE_MODE.ARIA'
            | translate: { role: roleLabel(), alive: w.alive, busy: w.busy, status: w.status }
        "
        data-testid="queue-mode-badge"
        [attr.data-status]="w.status"
      >
        <span>{{ roleLabel() }}</span>
        <span
          aria-hidden="true"
          class="inline-block h-2 w-2 rounded-full bg-[var(--el-success)]"
        ></span>
        <span aria-hidden="true">·</span>
        <span data-testid="queue-mode-workers">{{
          'QUEUE_MODE.WORKERS' | translate: { count: w.alive }
        }}</span>
        <span
          aria-hidden="true"
          class="inline-block h-2 w-2 rounded-full"
          [class]="workersDotClass()"
        ></span>
        @if (w.busy > 0) {
          <span class="text-[var(--el-text-muted)]">{{
            'QUEUE_MODE.BUSY' | translate: { count: w.busy }
          }}</span>
        }
        @if (w.status !== 'ok') {
          <span data-testid="queue-mode-degraded">{{ 'QUEUE_MODE.DEGRADED' | translate }}</span>
        }
      </span>
    }
  `,
})
export class QueueModeBadgeComponent {
  readonly workers = input<WorkersHealth | null>(null);
  readonly processRole = input<ProcessRole | null>(null);

  readonly roleLabel = computed(() => this.processRole() ?? this.workers()?.role ?? 'main');

  workersDotClass(): string {
    switch (this.workers()?.status) {
      case 'ok':
        return 'bg-[var(--el-success)]';
      case 'degraded':
        return 'bg-[var(--el-demo)]';
      default:
        return 'bg-[var(--el-danger)]';
    }
  }
}
