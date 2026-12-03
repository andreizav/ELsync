import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  isDevMode,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { MatMenuModule, type MatMenuTrigger } from '@angular/material/menu';
import { QueueModeBadgeComponent } from './queue-mode-badge.component';
import { RouterLink, RouterLinkActive } from '@angular/router';
import type {
  ChatScopeTypeV3,
  NodeCatalogItem,
  NodeKind,
  ProcessRole,
  WorkersHealth,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { I18nService } from '../../core/i18n.service';
import type {
  ConsoleContext,
  ContextNodeOption,
  CoreUiStatus,
  TokenBudgetView,
  WorkflowOption,
} from '../../core/shell-store.service';

const SCOPES: readonly ChatScopeTypeV3[] = ['PROJECT', 'WORKFLOW', 'NODE'];

/**
 * Верхняя панель и строка статуса пульта (§16.2, V3-09): ядро + tenant, устройства, алерты,
 * бюджет токенов, контекст PROJECT | WORKFLOW | NODE, активная модель; каталог узлов и
 * экспорт/импорт — на десктопе (`md:`), навигация — в левой рейке оболочки.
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

        <div
          class="flex items-center gap-1 border-l border-[var(--el-border)] pl-2"
          role="group"
          [attr.aria-label]="'STATUS_STRIP.CONTEXT_LABEL' | translate"
          data-testid="context-selector"
        >
          <label for="context-scope" class="visually-hidden">
            {{ 'STATUS_STRIP.CONTEXT_LABEL' | translate }}
          </label>
          <select
            id="context-scope"
            data-testid="context-scope"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-1.5 py-1 text-[11px] text-[var(--el-text)]"
            [value]="consoleContext().scopeType"
            (change)="onScopeChange($event)"
          >
            <option value="PROJECT">{{ 'STATUS_STRIP.SCOPE.PROJECT' | translate }}</option>
            <option value="WORKFLOW">{{ 'STATUS_STRIP.SCOPE.WORKFLOW' | translate }}</option>
            <option value="NODE">{{ 'STATUS_STRIP.SCOPE.NODE' | translate }}</option>
          </select>
          @if (consoleContext().scopeType !== 'PROJECT') {
            <label for="context-workflow" class="visually-hidden">
              {{ 'STATUS_STRIP.PICK_WORKFLOW' | translate }}
            </label>
            <select
              id="context-workflow"
              data-testid="context-workflow"
              class="max-w-[9rem] rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-1.5 py-1 text-[11px] text-[var(--el-text)]"
              [value]="consoleContext().workflowId ?? ''"
              (change)="onWorkflowPick($event)"
            >
              <option value="">{{ 'STATUS_STRIP.PICK_WORKFLOW' | translate }}</option>
              @for (w of workflowOptions(); track w.id) {
                <option [value]="w.id" [selected]="w.id === consoleContext().workflowId">
                  {{ w.name }}
                </option>
              }
            </select>
          }
          @if (consoleContext().scopeType === 'NODE' && consoleContext().workflowId) {
            <label for="context-node" class="visually-hidden">
              {{ 'STATUS_STRIP.PICK_NODE' | translate }}
            </label>
            <select
              id="context-node"
              data-testid="context-node"
              class="max-w-[9rem] rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-1.5 py-1 text-[11px] text-[var(--el-text)]"
              [value]="consoleContext().nodeId ?? ''"
              (change)="onNodePick($event)"
            >
              <option value="">{{ 'STATUS_STRIP.PICK_NODE' | translate }}</option>
              @for (n of contextNodes(); track n.id) {
                <option [value]="n.id" [selected]="n.id === consoleContext().nodeId">
                  {{ n.label }}
                </option>
              }
            </select>
          }
        </div>

        @if (activeModel(); as model) {
          <a
            routerLink="/"
            class="inline-flex max-w-[12rem] items-center gap-1 truncate rounded-full border border-[var(--el-border)] px-2 py-1 text-[11px] text-[var(--el-text-muted)] no-underline hover:text-[var(--el-text)]"
            [attr.title]="'STATUS_STRIP.MODEL_HINT' | translate"
            data-testid="active-model"
          >
            <span aria-hidden="true">🧠</span><span class="truncate">{{ model }}</span>
          </a>
        }

        <div class="hidden items-center gap-1 border-l border-[var(--el-border)] pl-2 md:flex">
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)] disabled:opacity-45"
            [disabled]="!activeWorkflowId()"
            (click)="exportCurrent.emit()"
          >
            {{ 'TOPBAR.EXPORT' | translate }}
          </button>
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
            (click)="importWorkflow.emit()"
          >
            {{ 'TOPBAR.IMPORT' | translate }}
          </button>
        </div>

        <div
          class="hidden items-center gap-1 border-l border-[var(--el-border)] pl-2 md:flex"
          data-testid="catalog-dropdowns"
        >
          <button
            #triggersTrigger="matMenuTrigger"
            type="button"
            [matMenuTriggerFor]="triggersMenu"
            (menuOpened)="resetSearch('TRIGGER')"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
          >
            {{ 'TOPBAR.TRIGGERS' | translate }} ▾
          </button>
          <mat-menu #triggersMenu="matMenu">
            <div class="px-2 pb-1.5 pt-1" (click)="$event.stopPropagation()">
              <label for="search-triggers" class="visually-hidden">
                {{ 'TOPBAR.SEARCH_NODES' | translate }}
              </label>
              <input
                #triggersSearchInput
                id="search-triggers"
                type="search"
                [value]="triggerSearch()"
                (input)="triggerSearch.set(readInput($event))"
                (keydown)="$event.stopPropagation()"
                [placeholder]="'TOPBAR.SEARCH_NODES' | translate"
                class="w-56 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
              />
            </div>
            @for (item of filteredTriggers(); track item.manifest.key) {
              <button mat-menu-item type="button" (click)="selectNode.emit(item)">
                <span class="flex items-center justify-between gap-2 text-xs">
                  <span>{{ i18n.localizedText(item.manifest.name, item.manifest.key) }}</span>
                  <span class="rounded border border-[var(--el-border)] px-1 text-[10px]">
                    {{ 'STATUS.' + item.status | translate }}
                  </span>
                </span>
              </button>
            } @empty {
              <div class="px-3 py-2 text-xs text-[var(--el-text-muted)]">
                {{ 'TOPBAR.NO_NODES' | translate }}
              </div>
            }
          </mat-menu>

          <button
            type="button"
            [matMenuTriggerFor]="actionsMenu"
            (menuOpened)="resetSearch('ACTION')"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
          >
            {{ 'TOPBAR.ACTIONS' | translate }} ▾
          </button>
          <mat-menu #actionsMenu="matMenu">
            <div class="px-2 pb-1.5 pt-1" (click)="$event.stopPropagation()">
              <label for="search-actions" class="visually-hidden">
                {{ 'TOPBAR.SEARCH_NODES' | translate }}
              </label>
              <input
                id="search-actions"
                type="search"
                [value]="actionSearch()"
                (input)="actionSearch.set(readInput($event))"
                (keydown)="$event.stopPropagation()"
                [placeholder]="'TOPBAR.SEARCH_NODES' | translate"
                class="w-56 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
              />
            </div>
            @for (item of filteredActions(); track item.manifest.key) {
              <button mat-menu-item type="button" (click)="selectNode.emit(item)">
                <span class="flex items-center justify-between gap-2 text-xs">
                  <span>{{ i18n.localizedText(item.manifest.name, item.manifest.key) }}</span>
                  <span class="rounded border border-[var(--el-border)] px-1 text-[10px]">
                    {{ 'STATUS.' + item.status | translate }}
                  </span>
                </span>
              </button>
            } @empty {
              <div class="px-3 py-2 text-xs text-[var(--el-text-muted)]">
                {{ 'TOPBAR.NO_NODES' | translate }}
              </div>
            }
          </mat-menu>

          <button
            type="button"
            [matMenuTriggerFor]="destinationsMenu"
            (menuOpened)="resetSearch('DESTINATION')"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
          >
            {{ 'TOPBAR.DESTINATIONS' | translate }} ▾
          </button>
          <mat-menu #destinationsMenu="matMenu">
            <div class="px-2 pb-1.5 pt-1" (click)="$event.stopPropagation()">
              <label for="search-destinations" class="visually-hidden">
                {{ 'TOPBAR.SEARCH_NODES' | translate }}
              </label>
              <input
                id="search-destinations"
                type="search"
                [value]="destinationSearch()"
                (input)="destinationSearch.set(readInput($event))"
                (keydown)="$event.stopPropagation()"
                [placeholder]="'TOPBAR.SEARCH_NODES' | translate"
                class="w-56 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
              />
            </div>
            @for (item of filteredDestinations(); track item.manifest.key) {
              <button mat-menu-item type="button" (click)="selectNode.emit(item)">
                <span class="flex items-center justify-between gap-2 text-xs">
                  <span>{{ i18n.localizedText(item.manifest.name, item.manifest.key) }}</span>
                  <span class="rounded border border-[var(--el-border)] px-1 text-[10px]">
                    {{ 'STATUS.' + item.status | translate }}
                  </span>
                </span>
              </button>
            } @empty {
              <div class="px-3 py-2 text-xs text-[var(--el-text-muted)]">
                {{ 'TOPBAR.NO_NODES' | translate }}
              </div>
            }
          </mat-menu>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="hidden rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 text-xs hover:border-[var(--el-accent)] md:inline-block"
          [attr.aria-pressed]="chatDrawerOpen()"
          [attr.aria-label]="
            (chatDrawerOpen() ? 'TOPBAR.CLOSE_CHAT_DRAWER' : 'TOPBAR.OPEN_CHAT_DRAWER') | translate
          "
          (click)="toggleChatDrawer.emit()"
        >
          {{ 'NAV.CHAT' | translate }}
        </button>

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

        <button
          type="button"
          class="hidden rounded-[var(--el-radius)] border border-[var(--el-accent)] bg-[rgba(47,129,247,0.14)] px-2.5 py-1 text-xs font-medium text-[var(--el-text)] hover:bg-[rgba(47,129,247,0.25)] md:inline-block"
          (click)="addNode.emit()"
        >
          {{ 'TOPBAR.ADD_NODE' | translate }}
        </button>
      </div>
    </header>
  `,
})
export class TopBarComponent {
  readonly i18n = inject(I18nService);
  readonly translate = inject(TranslateService);
  /** Ссылка на dev-галерею `/lab` (V3-01): только в dev-сборках, в production её нет. */
  readonly devMode = isDevMode();

  readonly coreStatus = input.required<CoreUiStatus>();
  readonly activeWorkflowId = input<string | null>(null);
  /** V3-05: активный tenant (`owner`); null — ещё неизвестен (нет связи с ядром). */
  readonly tenantId = input<string | null>(null);
  readonly triggers = input<NodeCatalogItem[]>([]);
  readonly actions = input<NodeCatalogItem[]>([]);
  readonly destinations = input<NodeCatalogItem[]>([]);
  readonly openAlertsCount = input(0);
  readonly chatDrawerOpen = input(false);
  readonly devicesCount = input(0);
  readonly tokenBudget = input<TokenBudgetView | null>(null);
  readonly consoleContext = input<ConsoleContext>({ scopeType: 'PROJECT' });
  readonly workflowOptions = input<WorkflowOption[]>([]);
  readonly contextNodes = input<ContextNodeOption[]>([]);
  readonly activeModel = input<string | null>(null);
  /** V3-12: живые воркеры `workflow_runs` и роль процесса ядра (Queue Mode). */
  readonly workers = input<WorkersHealth | null>(null);
  readonly processRole = input<ProcessRole | null>(null);

  readonly exportCurrent = output();
  readonly importWorkflow = output();
  readonly selectNode = output<NodeCatalogItem>();
  readonly addNode = output();
  readonly toggleChatDrawer = output();
  readonly contextChange = output<ConsoleContext>();

  readonly triggerSearch = signal('');
  readonly actionSearch = signal('');
  readonly destinationSearch = signal('');

  private readonly triggersTrigger = viewChild<MatMenuTrigger>('triggersTrigger');
  private readonly triggersSearchInput =
    viewChild<ElementRef<HTMLInputElement>>('triggersSearchInput');

  readonly filteredTriggers = computed(() =>
    this.filterItems(this.triggers(), this.triggerSearch()),
  );
  readonly filteredActions = computed(() => this.filterItems(this.actions(), this.actionSearch()));
  readonly filteredDestinations = computed(() =>
    this.filterItems(this.destinations(), this.destinationSearch()),
  );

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

  resetSearch(kind: NodeKind): void {
    if (kind === 'TRIGGER') this.triggerSearch.set('');
    if (kind === 'ACTION') this.actionSearch.set('');
    if (kind === 'DESTINATION') this.destinationSearch.set('');
  }

  focusNodeSearch(): void {
    this.triggersTrigger()?.openMenu();
    setTimeout(() => {
      this.triggersSearchInput()?.nativeElement.focus();
    }, 0);
  }

  private readSelect(event: Event): string {
    return (event.target as HTMLSelectElement | null)?.value ?? '';
  }

  readInput(event: Event): string {
    return (event.target as HTMLInputElement | null)?.value ?? '';
  }

  onScopeChange(event: Event): void {
    const scopeType = SCOPES.find((s) => s === this.readSelect(event));
    if (!scopeType) return;
    const current = this.consoleContext();
    this.contextChange.emit({
      scopeType,
      ...(scopeType !== 'PROJECT' && current.workflowId && { workflowId: current.workflowId }),
    });
  }

  onWorkflowPick(event: Event): void {
    const workflowId = this.readSelect(event);
    this.contextChange.emit({
      scopeType: this.consoleContext().scopeType,
      ...(workflowId && { workflowId }),
    });
  }

  onNodePick(event: Event): void {
    const nodeId = this.readSelect(event);
    const current = this.consoleContext();
    this.contextChange.emit({
      scopeType: 'NODE',
      ...(current.workflowId && { workflowId: current.workflowId }),
      ...(nodeId && { nodeId }),
    });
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

  private filterItems(items: NodeCatalogItem[], query: string): NodeCatalogItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const name = this.i18n.localizedText(item.manifest.name, item.manifest.key).toLowerCase();
      return name.includes(q) || item.manifest.key.toLowerCase().includes(q);
    });
  }
}
