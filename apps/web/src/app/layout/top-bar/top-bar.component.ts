import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  isDevMode,
  output,
} from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import { QueueModeBadgeComponent } from './queue-mode-badge.component';
import { RouterLink, RouterLinkActive } from '@angular/router';
import type { ProcessRole, WorkersHealth } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { I18nService } from '../../core/i18n.service';
import { DEV_MOCK_API } from '../../dev/dev-tools';
import type { CoreUiStatus, TokenBudgetView } from '../../core/shell-store.service';

/**
 * Верхняя панель — строка статуса пульта (§16.2, V3-09, V3-11b): ядро + tenant, Queue Mode,
 * устройства, алерты, бюджет токенов и глобальные переключатели (пульт-«телефон», язык). Действия
 * над сценарием живут там, где сценарий (V3-11b): каталог узлов и экспорт — в редакторе сценария,
 * импорт и создание — в разделе «Сценарии»; навигация — в левой панели оболочки.
 */
@Component({
  selector: 'els-top-bar',
  imports: [MatMenuModule, QueueModeBadgeComponent, RouterLink, RouterLinkActive, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header
      class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-xs text-[var(--el-text)]"
    >
      <div class="flex flex-wrap items-center gap-2">
        <a
          routerLink="/"
          class="font-semibold tracking-tight text-sm text-[var(--el-text)] no-underline pr-1"
        >
          {{ 'APP.TITLE' | translate }}
        </a>

        <span
          class="inline-flex items-center gap-1.5 rounded-full border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 text-xs font-medium"
          role="status"
          [attr.aria-label]="
            'APP.CORE_STATUS.ARIA_LABEL' | translate: { status: (coreStatusKey() | translate) }
          "
          data-testid="core-status-badge"
        >
          <span
            aria-hidden="true"
            class="inline-block h-2 w-2 rounded-full"
            [class]="statusDotClass()"
          ></span>
          <span>{{ coreStatusKey() | translate }}</span>
        </span>

        <els-queue-mode-badge [workers]="workers()" [processRole]="processRole()" />

        @if (tenantId(); as tenant) {
          <span
            class="inline-flex items-center rounded-full border border-[var(--el-border)] px-2 py-1 font-mono text-[11px] text-[var(--el-text-muted)]"
            [attr.title]="'APP.TENANT.HINT' | translate"
            data-testid="tenant-badge"
          >
            {{ 'APP.TENANT.LABEL' | translate: { tenant } }}
          </span>
        }

        <a
          routerLink="/devices"
          class="inline-flex items-center gap-1 rounded-full border border-[var(--el-border)] px-2 py-1 text-[11px] text-[var(--el-text-muted)] no-underline hover:border-[var(--el-accent)] hover:text-[var(--el-text)]"
          [attr.aria-label]="'STATUS_STRIP.DEVICES_ARIA' | translate: { count: devicesCount() }"
          data-testid="devices-indicator"
        >
          <span aria-hidden="true">📱</span>{{ devicesCount() }}
        </a>

        <a
          routerLink="/alerts"
          class="inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] no-underline"
          [class]="
            openAlertsCount() > 0
              ? 'border-[var(--el-danger)] text-[var(--el-danger)]'
              : 'border-[var(--el-border)] text-[var(--el-text-muted)] hover:text-[var(--el-text)]'
          "
          [attr.aria-label]="'STATUS_STRIP.ALERTS_ARIA' | translate: { count: openAlertsCount() }"
          data-testid="alerts-indicator"
        >
          <span aria-hidden="true">⚠</span>{{ openAlertsCount() }}
        </a>

        @if (tokenBudget(); as budget) {
          <a
            routerLink="/settings"
            [queryParams]="{ tab: 'usage' }"
            class="inline-flex items-center gap-1 rounded-full border px-2 py-1 font-mono text-[11px] no-underline hover:text-[var(--el-text)]"
            [class.border-[var(--el-border)]]="budgetLevel(budget) === 'ok'"
            [class.text-[var(--el-text-muted)]]="budgetLevel(budget) === 'ok'"
            [class.border-[var(--el-warning)]]="budgetLevel(budget) === 'warning'"
            [class.text-[var(--el-warning)]]="budgetLevel(budget) === 'warning'"
            [class.border-[var(--el-danger)]]="budgetLevel(budget) === 'exceeded'"
            [class.text-[var(--el-danger)]]="budgetLevel(budget) === 'exceeded'"
            [attr.title]="budgetHint(budget)"
            [attr.data-level]="budgetLevel(budget)"
            data-testid="token-budget"
          >
            {{ formatTokens(budget.tokens) }} · {{ formatCost(budget.costUsd) }}
            @if (budget.budget; as hot) {
              <span
                class="relative ml-1 inline-block h-1.5 w-10 overflow-hidden rounded-full bg-[var(--el-border)]"
                aria-hidden="true"
              >
                <span
                  class="absolute inset-y-0 left-0 rounded-full bg-current"
                  [style.width.%]="percent(hot.ratio)"
                ></span>
              </span>
              <span data-testid="token-budget-percent">{{ percent(hot.ratio) }}%</span>
            }
          </a>
        }
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <!-- V3-11a: пульт-«телефон» — закреплён справа (≥ 1280 px) или выезжает поверх. -->
        <button
          type="button"
          class="hidden rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 text-xs hover:border-[var(--el-accent)] sm:inline-block"
          [attr.aria-pressed]="phoneOpen()"
          [attr.aria-label]="(phoneOpen() ? 'PHONE.HIDE' : 'PHONE.SHOW') | translate"
          data-testid="phone-toggle"
          (click)="togglePhone.emit()"
        >
          {{ 'PHONE.TITLE' | translate }}
        </button>

        @if (mockApi) {
          <span
            class="inline-flex items-center gap-1 rounded-full border border-[var(--el-demo)] bg-[rgba(210,153,34,0.14)] px-2 py-1 text-[11px] font-medium text-[var(--el-demo)]"
            [attr.title]="'TOPBAR.MOCK_DATA_HINT' | translate"
            data-testid="mock-data-badge"
          >
            {{ 'TOPBAR.MOCK_DATA' | translate }}
          </span>
        }

        @if (devMode) {
          <a
            routerLink="/lab"
            routerLinkActive="border-[var(--el-accent)] bg-[rgba(210,153,34,0.18)]"
            class="rounded-[var(--el-radius)] border border-[var(--el-demo)] px-2 py-1 text-xs font-medium text-[var(--el-demo)] no-underline hover:bg-[rgba(210,153,34,0.18)]"
            [attr.aria-label]="'TOPBAR.LAB_ARIA' | translate"
            data-testid="lab-link"
          >
            {{ 'TOPBAR.LAB' | translate }}
          </a>
        }

        <button
          type="button"
          [matMenuTriggerFor]="langMenu"
          [attr.aria-label]="'APP.LANGUAGE.SWITCH_ARIA' | translate"
          data-testid="language-switcher"
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs font-medium uppercase hover:border-[var(--el-accent)]"
        >
          {{ i18n.lang() }}
        </button>
        <mat-menu #langMenu="matMenu">
          <button mat-menu-item type="button" (click)="switchLang('ru')">
            {{ 'APP.LANGUAGE.RU' | translate }}
          </button>
          <button mat-menu-item type="button" (click)="switchLang('en')">
            {{ 'APP.LANGUAGE.EN' | translate }}
          </button>
        </mat-menu>
      </div>
    </header>
  `,
})
export class TopBarComponent {
  readonly i18n = inject(I18nService);
  readonly translate = inject(TranslateService);
  /** Ссылка на dev-галерею `/lab` (V3-01): только в dev-сборках, в production её нет. */
  readonly devMode = isDevMode();
  /** V3-11b: `pnpm dev:ui` — данные из фикстур, не с сервера; бейдж «Демо-данные» это показывает. */
  readonly mockApi = DEV_MOCK_API;

  readonly coreStatus = input.required<CoreUiStatus>();
  /** V3-05: активный tenant (`owner`); null — ещё неизвестен (нет связи с ядром). */
  readonly tenantId = input<string | null>(null);
  readonly openAlertsCount = input(0);
  readonly phoneOpen = input(false);
  readonly devicesCount = input(0);
  readonly tokenBudget = input<TokenBudgetView | null>(null);
  /** V3-12: живые воркеры `workflow_runs` и роль процесса ядра (Queue Mode). */
  readonly workers = input<WorkersHealth | null>(null);
  readonly processRole = input<ProcessRole | null>(null);

  readonly togglePhone = output();

  coreStatusKey(): string {
    switch (this.coreStatus()) {
      case 'active':
        return 'APP.CORE_STATUS.ACTIVE';
      case 'degraded':
        return 'APP.CORE_STATUS.DEGRADED';
      case 'restarting':
        return 'APP.CORE_STATUS.RESTARTING';
      case 'offline':
        return 'APP.CORE_STATUS.OFFLINE';
    }
  }

  statusDotClass(): string {
    switch (this.coreStatus()) {
      case 'active':
        return 'bg-[var(--el-success)]';
      case 'degraded':
      case 'restarting':
        return 'bg-[var(--el-demo)]';
      case 'offline':
        return 'bg-[var(--el-danger)]';
    }
  }

  formatTokens(tokens: number): string {
    return new Intl.NumberFormat(this.i18n.lang(), {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(tokens);
  }

  budgetLevel(view: TokenBudgetView): 'ok' | 'warning' | 'exceeded' {
    return view.budget?.level ?? 'ok';
  }

  /** Доля бюджета в процентах для полосы (0–100, «100+» обрезается полосой). */
  percent(ratio: number): number {
    return Math.min(999, Math.round(ratio * 100));
  }

  budgetHint(view: TokenBudgetView): string {
    const base = this.translate.instant('STATUS_STRIP.BUDGET_HINT') as string;
    const hot = view.budget;
    if (!hot) return base;
    const scope = this.translate.instant('BUDGET.SCOPE.' + hot.scope) as string;
    const limit = this.translate.instant('STATUS_STRIP.BUDGET_LIMIT_HINT', {
      scope,
      percent: this.percent(hot.ratio),
    }) as string;
    return `${base} · ${limit}`;
  }

  formatCost(costUsd: number | null): string {
    return costUsd === null ? '$—' : `$${costUsd.toFixed(2)}`;
  }

  switchLang(lang: 'ru' | 'en'): void {
    void this.i18n.setLang(lang);
  }
}
