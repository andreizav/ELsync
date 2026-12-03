import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
  type OnInit,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  UpsertTokenBudgetRequestSchema,
  type BudgetLimitAction,
  type TokenBudgetScope,
  type TokenBudgetStatus,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { I18nService } from '../../../core/i18n.service';
import { ShellStoreService } from '../../../core/shell-store.service';

const SCOPES: readonly TokenBudgetScope[] = ['daily', 'session', 'job'];
const ACTIONS: readonly BudgetLimitAction[] = ['pause', 'switch_to_local'];

/**
 * Бюджеты токенов (V3-17, spec §13): окна `daily | session | job`, полоса расхода с отметкой
 * порога предупреждения, действие на 100 % (пауза / локальная модель) и форма upsert.
 * `staticBudgets` — фикстуры для `/lab` (без API).
 */
@Component({
  selector: 'els-token-budgets-panel',
  imports: [FormsModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="rounded-[var(--el-radius)] border border-[var(--el-border)] p-3"
      data-testid="token-budgets"
    >
      <h3 class="text-sm font-semibold">{{ 'BUDGET.TITLE' | translate }}</h3>
      <p class="mt-1 text-xs text-[var(--el-text-muted)]">{{ 'BUDGET.HINT' | translate }}</p>

      <ul class="mt-3 flex flex-col gap-2">
        @for (item of budgets(); track item.budget.id) {
          <li
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2 text-xs"
            [attr.data-level]="item.level"
            data-testid="token-budget-row"
          >
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold">{{
                'BUDGET.SCOPE.' + item.budget.scope | translate
              }}</span>
              @if (item.budget.scopeId) {
                <span class="font-mono text-[var(--el-text-muted)]">{{ item.budget.scopeId }}</span>
              }
              <span
                class="rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide"
                [class.border-[var(--el-border)]]="item.level === 'ok'"
                [class.text-[var(--el-success)]]="item.level === 'ok'"
                [class.border-[var(--el-warning)]]="item.level === 'warning'"
                [class.text-[var(--el-warning)]]="item.level === 'warning'"
                [class.border-[var(--el-danger)]]="item.level === 'exceeded'"
                [class.text-[var(--el-danger)]]="item.level === 'exceeded'"
              >
                {{ 'BUDGET.LEVEL.' + item.level | translate }} · {{ percent(item.ratio) }}%
              </span>
              <span class="ml-auto text-[var(--el-text-muted)]">
                {{ 'BUDGET.ON_LIMIT' | translate }}:
                {{ 'BUDGET.ACTION.' + item.budget.onLimitAction | translate }}
              </span>
              @if (!readOnly()) {
                <button
                  type="button"
                  class="els-btn-danger px-2 py-0.5 text-[11px]"
                  [attr.aria-label]="'BUDGET.DELETE' | translate"
                  (click)="remove(item)"
                >
                  ✕
                </button>
              }
            </div>

            <div
              class="relative mt-2 h-2 overflow-hidden rounded-full bg-[var(--el-border)]"
              role="progressbar"
              [attr.aria-valuenow]="percent(item.ratio)"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <div
                class="absolute inset-y-0 left-0 rounded-full"
                [class.bg-[var(--el-accent)]]="item.level === 'ok'"
                [class.bg-[var(--el-warning)]]="item.level === 'warning'"
                [class.bg-[var(--el-danger)]]="item.level === 'exceeded'"
                [style.width.%]="bar(item.ratio)"
              ></div>
              <div
                class="absolute inset-y-0 w-px bg-[var(--el-text)]"
                [style.left.%]="bar(item.budget.warnRatio)"
                [attr.title]="
                  'BUDGET.WARN_MARK' | translate: { percent: percent(item.budget.warnRatio) }
                "
              ></div>
            </div>

            <div class="mt-1 flex flex-wrap gap-3 font-mono text-[var(--el-text-muted)]">
              @if (item.budget.maxTokens !== null) {
                <span>{{ fmt(item.usedTokens) }} / {{ fmt(item.budget.maxTokens) }} tok</span>
              }
              @if (item.budget.maxCostUsd !== null) {
                <span>
                  {{ item.usedCostUsd === null ? '$—' : '$' + item.usedCostUsd.toFixed(2) }} /
                  {{ '$' + item.budget.maxCostUsd }}
                </span>
              }
              <span>{{
                'BUDGET.WARN_AT' | translate: { percent: percent(item.budget.warnRatio) }
              }}</span>
            </div>
          </li>
        } @empty {
          <li class="text-xs text-[var(--el-text-muted)]" data-testid="token-budgets-empty">
            {{ 'BUDGET.EMPTY' | translate }}
          </li>
        }
      </ul>

      @if (!readOnly()) {
        <form
          class="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3"
          data-testid="token-budget-form"
          (ngSubmit)="save()"
        >
          <label class="flex flex-col gap-1">
            {{ 'BUDGET.FIELD.SCOPE' | translate }}
            <select
              name="scope"
              class="els-input"
              [ngModel]="scope()"
              (ngModelChange)="scope.set($event)"
            >
              @for (s of scopes; track s) {
                <option [value]="s">{{ 'BUDGET.SCOPE.' + s | translate }}</option>
              }
            </select>
          </label>
          @if (scope() !== 'daily') {
            <label class="flex flex-col gap-1">
              {{ 'BUDGET.FIELD.SCOPE_ID.' + scope() | translate }}
              <input
                name="scopeId"
                class="els-input font-mono"
                [ngModel]="scopeId()"
                (ngModelChange)="scopeId.set($event)"
              />
            </label>
          }
          <label class="flex flex-col gap-1">
            {{ 'BUDGET.FIELD.MAX_TOKENS' | translate }}
            <input
              name="maxTokens"
              type="number"
              min="1"
              class="els-input"
              [ngModel]="maxTokens()"
              (ngModelChange)="maxTokens.set($event)"
            />
          </label>
          <label class="flex flex-col gap-1">
            {{ 'BUDGET.FIELD.MAX_COST' | translate }}
            <input
              name="maxCostUsd"
              inputmode="decimal"
              placeholder="5.00"
              class="els-input"
              [ngModel]="maxCostUsd()"
              (ngModelChange)="maxCostUsd.set($event)"
            />
          </label>
          <label class="flex flex-col gap-1">
            {{ 'BUDGET.FIELD.WARN' | translate }}
            <input
              name="warnPercent"
              type="number"
              min="1"
              max="99"
              class="els-input"
              [ngModel]="warnPercent()"
              (ngModelChange)="warnPercent.set(+$event)"
            />
          </label>
          <label class="flex flex-col gap-1">
            {{ 'BUDGET.ON_LIMIT' | translate }}
            <select
              name="onLimitAction"
              class="els-input"
              [ngModel]="onLimitAction()"
              (ngModelChange)="onLimitAction.set($event)"
            >
              @for (a of actions; track a) {
                <option [value]="a">{{ 'BUDGET.ACTION.' + a | translate }}</option>
              }
            </select>
          </label>
          <div class="col-span-full flex items-center gap-2">
            <button
              type="submit"
              class="els-btn-primary"
              [disabled]="saving()"
              data-testid="token-budget-save"
            >
              {{ 'BUDGET.SAVE' | translate }}
            </button>
            @if (error(); as message) {
              <span class="text-[var(--el-danger)]" role="alert">{{ message }}</span>
            }
          </div>
        </form>
      }
    </section>
  `,
})
export class TokenBudgetsPanelComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);
  private readonly i18n = inject(I18nService);

  /** Фикстуры `/lab`: панель только для чтения, без API. */
  readonly staticBudgets = input<TokenBudgetStatus[] | null>(null);

  readonly scopes = SCOPES;
  readonly actions = ACTIONS;
  readonly readOnly = computed(() => this.staticBudgets() !== null);
  readonly budgets = computed(() => this.staticBudgets() ?? this.store.tokenBudgets());

  readonly scope = signal<TokenBudgetScope>('daily');
  readonly scopeId = signal('');
  readonly maxTokens = signal<number | null>(null);
  readonly maxCostUsd = signal('');
  readonly warnPercent = signal(80);
  readonly onLimitAction = signal<BudgetLimitAction>('pause');
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  /** Входы привязаны только к `ngOnInit`: в конструкторе `staticBudgets` ещё null. */
  ngOnInit(): void {
    if (this.staticBudgets() === null) void this.store.refreshUsage();
  }

  percent(ratio: number): number {
    return Math.round(ratio * 100);
  }

  bar(ratio: number): number {
    return Math.min(100, Math.max(0, ratio * 100));
  }

  fmt(n: number): string {
    return new Intl.NumberFormat(this.i18n.lang(), {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(n);
  }

  async save(): Promise<void> {
    const maxTokens = this.maxTokens();
    const cost = this.maxCostUsd().trim().replace(',', '.');
    const parsed = UpsertTokenBudgetRequestSchema.safeParse({
      scope: this.scope(),
      scopeId: this.scope() === 'daily' ? null : this.scopeId().trim() || null,
      maxTokens: maxTokens === null || String(maxTokens) === '' ? null : Number(maxTokens),
      maxCostUsd: cost === '' ? null : cost,
      warnRatio: this.warnPercent() / 100,
      onLimitAction: this.onLimitAction(),
    });
    if (!parsed.success) {
      this.error.set(
        parsed.error.issues[0]?.message ?? (this.translate.instant('BUDGET.INVALID') as string),
      );
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.api.putTokenBudget(parsed.data);
      await this.store.refreshUsage();
      this.store.notify(this.translate.instant('BUDGET.SAVED') as string);
    } catch {
      this.error.set(this.translate.instant('BUDGET.SAVE_FAILED') as string);
    } finally {
      this.saving.set(false);
    }
  }

  async remove(item: TokenBudgetStatus): Promise<void> {
    try {
      await this.api.deleteTokenBudget(item.budget.id);
      await this.store.refreshUsage();
    } catch {
      this.store.notify(this.translate.instant('BUDGET.SAVE_FAILED') as string, 'error');
    }
  }
}
