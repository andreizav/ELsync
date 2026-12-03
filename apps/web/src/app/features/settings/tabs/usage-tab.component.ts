import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { UsageGroupBy, UsageSummaryResponse } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { TokenBudgetsPanelComponent } from './token-budgets-panel.component';

const GROUPS: readonly UsageGroupBy[] = ['provider', 'model', 'routine', 'day'];
const PERIODS = [1, 7, 30, 90] as const;

/** Токены и стоимость (§11.4): бюджеты с порогами (V3-17), таблица и полосы расхода за период. */
@Component({
  selector: 'els-usage-tab',
  imports: [FormsModule, TranslatePipe, TokenBudgetsPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <els-token-budgets-panel class="mb-4 block" />
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <select
        name="groupBy"
        class="els-input"
        [ngModel]="groupBy()"
        (ngModelChange)="groupBy.set($event); reload()"
      >
        @for (group of groups; track group) {
          <option [value]="group">{{ 'SETTINGS.USAGE.GROUP.' + group | translate }}</option>
        }
      </select>
      <select
        name="period"
        class="els-input"
        [ngModel]="days()"
        (ngModelChange)="days.set(+$event); reload()"
      >
        @for (period of periods; track period) {
          <option [value]="period">
            {{ 'SETTINGS.USAGE.DAYS' | translate: { days: period } }}
          </option>
        }
      </select>
    </div>
    @if (summary(); as data) {
      <p class="mt-3 text-xs">
        {{
          'SETTINGS.USAGE.TOTAL'
            | translate: { input: data.totalInputTokens, output: data.totalOutputTokens }
        }}
        ·
        {{
          data.totalCostUsd === null
            ? ('SETTINGS.USAGE.COST_UNKNOWN' | translate)
            : '$' + data.totalCostUsd.toFixed(4)
        }}
      </p>
      <table class="mt-2 w-full text-xs" data-testid="usage-table">
        <thead class="text-left text-[var(--el-text-muted)]">
          <tr>
            <th class="py-1">{{ 'SETTINGS.USAGE.KEY' | translate }}</th>
            <th>{{ 'SETTINGS.USAGE.CALLS' | translate }}</th>
            <th>{{ 'SETTINGS.USAGE.TOKENS' | translate }}</th>
            <th class="w-1/3"></th>
            <th>USD</th>
          </tr>
        </thead>
        <tbody>
          @for (bucket of data.buckets; track bucket.key) {
            <tr class="border-t border-[var(--el-border)]">
              <td class="py-1 font-mono">{{ bucket.key }}</td>
              <td>{{ bucket.calls }}</td>
              <td>{{ bucket.inputTokens + bucket.outputTokens }}</td>
              <td>
                <div
                  class="h-2 rounded bg-[var(--el-accent)]"
                  [style.width.%]="share(bucket.inputTokens + bucket.outputTokens)"
                ></div>
              </td>
              <td>{{ bucket.costUsd === null ? '—' : bucket.costUsd.toFixed(4) }}</td>
            </tr>
          } @empty {
            <tr>
              <td colspan="5" class="py-2 text-[var(--el-text-muted)]">
                {{ 'SETTINGS.USAGE.EMPTY' | translate }}
              </td>
            </tr>
          }
        </tbody>
      </table>
    }
  `,
})
export class UsageTabComponent {
  private readonly api = inject(ApiService);
  readonly groups = GROUPS;
  readonly periods = PERIODS;
  readonly groupBy = signal<UsageGroupBy>('provider');
  readonly days = signal<number>(30);
  readonly summary = signal<UsageSummaryResponse | null>(null);
  private readonly maxTokens = computed(() =>
    Math.max(1, ...(this.summary()?.buckets ?? []).map((b) => b.inputTokens + b.outputTokens)),
  );

  constructor() {
    void this.reload();
  }

  share(tokens: number): number {
    return Math.round((tokens / this.maxTokens()) * 100);
  }

  async reload(): Promise<void> {
    const from = new Date(Date.now() - this.days() * 86_400_000).toISOString();
    this.summary.set(
      await this.api.getUsageSummary({ groupBy: this.groupBy(), from }).catch(() => null),
    );
  }
}
