import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import type { NodeCatalogItem } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from './core/api.service';
import { RealtimeService } from './core/realtime.service';
import { consoleContextFromUrl } from './core/console-context';
import { PhoneConsoleService } from './core/phone-console.service';
import { ShellStoreService } from './core/shell-store.service';
import { DialogsService } from './dialogs/dialogs.service';
import { PhoneConsoleComponent } from './features/phone/phone-console.component';
import { WorkflowTreeComponent } from './layout/workflow-tree/workflow-tree.component';
import { TopBarComponent } from './layout/top-bar/top-bar.component';
import { apiErrorMessage } from './core/api-error';

/** Пункт левого навигатора (§16.1). */
interface NavItem {
  path: string;
  icon: string;
  labelKey: string;
  testId: string;
  exact: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { path: '/', icon: '◎', labelKey: 'NAV.OVERVIEW', testId: 'nav-console', exact: true },
  {
    path: '/workflows',
    icon: '⛓',
    labelKey: 'NAV.WORKFLOWS',
    testId: 'nav-workflows',
    exact: false,
  },
  { path: '/archive', icon: '🗄', labelKey: 'NAV.ARCHIVE', testId: 'nav-archive', exact: false },
  { path: '/alerts', icon: '⚠', labelKey: 'NAV.ALERTS', testId: 'nav-alerts', exact: false },
  { path: '/devices', icon: '📱', labelKey: 'NAV.DEVICES', testId: 'nav-devices', exact: false },
  { path: '/settings', icon: '⚙', labelKey: 'NAV.SETTINGS', testId: 'nav-settings', exact: false },
];

/** Ширина, начиная с которой дерево сценариев встаёт колонкой (иначе — выезжающая панель). */
const DESKTOP_QUERY = '(min-width: 640px)';
/** V3-11a: с этой ширины пульт-«телефон» закреплён колонкой справа, ниже — выезжает поверх. */
const PHONE_DOCK_QUERY = '(min-width: 1280px)';

/**
 * Корневая оболочка elsync (§16.1, V3-09): строка статуса, левый навигатор (рейка `w-14` +
 * панель дерева сценариев: колонка на `/workflows*`, выезжающая панель на остальных экранах),
 * на мобильных ≤ 640 px — нижняя навигация и дерево поверх контента. Справа — пульт-«телефон»
 * (V3-11a): чат + экраны, контекст — из навигации; ≥ 1280 px закреплён, ниже — поверх контента,
 * на телефоне — во весь экран без корпуса.
 */
@Component({
  selector: 'els-root',
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    TranslatePipe,
    TopBarComponent,
    WorkflowTreeComponent,
    PhoneConsoleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="shell flex h-screen flex-col overflow-hidden bg-[var(--el-bg-canvas)] text-[var(--el-text)]"
    >
      <a href="#main-content" class="skip-link visually-hidden">
        {{ 'APP.SKIP_TO_MAIN' | translate }}
      </a>

      @if (realtime.restarting(); as restartInfo) {
        <div
          role="alert"
          class="border-b border-[var(--el-demo)] bg-[rgba(210,153,34,0.18)] px-4 py-2 text-center text-xs font-medium text-[var(--el-demo)]"
        >
          {{ 'APP.RESTART_BANNER' | translate: { etaSec: restartInfo.etaSec } }}
        </div>
      }

      <els-top-bar
        [coreStatus]="store.coreStatus()"
        [tenantId]="store.tenantId()"
        [activeWorkflowId]="store.activeWorkflowId()"
        [triggers]="store.triggers()"
        [actions]="store.actions()"
        [destinations]="store.destinations()"
        [openAlertsCount]="store.openAlertsCount()"
        [phoneOpen]="phone.open()"
        [devicesCount]="store.devicesCount()"
        [tokenBudget]="store.tokenBudget()"
        [workers]="store.workers()"
        [processRole]="store.processRole()"
        (exportCurrent)="onExportCurrent()"
        (importWorkflow)="dialogs.openImportWorkflow()"
        (selectNode)="onNodeSelected($event)"
        (addNode)="dialogs.openAddNode()"
        (togglePhone)="phone.toggle()"
      />

      <div class="relative flex flex-1 min-h-0 overflow-hidden">
        <nav
          [attr.aria-label]="'NAV.MAIN_LABEL' | translate"
          class="hidden w-14 shrink-0 flex-col items-center gap-1 border-r border-[var(--el-border)] bg-[var(--el-bg-surface)] py-2 sm:flex"
          data-testid="nav-rail"
        >
          @for (item of navItems; track item.path) {
            <a
              [routerLink]="item.path"
              routerLinkActive="border-[var(--el-accent)] bg-[rgba(47,129,247,0.14)] text-[var(--el-text)]"
              [routerLinkActiveOptions]="{ exact: item.exact }"
              class="relative flex h-10 w-10 items-center justify-center rounded-[var(--el-radius)] border border-transparent text-base text-[var(--el-text-muted)] no-underline hover:text-[var(--el-text)]"
              [attr.aria-label]="item.labelKey | translate"
              [attr.title]="item.labelKey | translate"
              [attr.data-testid]="item.testId"
            >
              <span aria-hidden="true">{{ item.icon }}</span>
              @if (item.path === '/alerts' && store.openAlertsCount() > 0) {
                <span
                  class="absolute -right-1 -top-1 rounded-full bg-[var(--el-danger)] px-1 text-[9px] font-semibold leading-4 text-white"
                  data-testid="nav-alerts-badge"
                >
                  {{ store.openAlertsCount() }}
                </span>
              }
            </a>
            @if (item.path === '/workflows') {
              <button
                type="button"
                class="flex h-7 w-10 items-center justify-center rounded-[var(--el-radius)] text-xs text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
                [attr.aria-pressed]="treeOpen()"
                [attr.aria-label]="'NAV.TREE_TOGGLE' | translate"
                [attr.title]="'NAV.TREE_TOGGLE' | translate"
                data-testid="tree-toggle"
                (click)="toggleTree()"
              >
                {{ treeOpen() ? '«' : '»' }}
              </button>
            }
          }
        </nav>

        @if (treeOpen()) {
          @if (!treeDocked()) {
            <button
              type="button"
              class="absolute inset-0 z-30 bg-black/40"
              [attr.aria-label]="'NAV.TREE_CLOSE' | translate"
              data-testid="tree-backdrop"
              (click)="treeOpen.set(false)"
            ></button>
          }
          <aside
            [attr.aria-label]="'TREE.SIDEBAR_LABEL' | translate"
            class="w-64 shrink-0 overflow-y-auto border-r border-[var(--el-border)] bg-[var(--el-bg-surface)]"
            [class]="
              treeDocked()
                ? ''
                : 'absolute inset-y-0 left-0 z-40 max-w-[85vw] shadow-2xl sm:left-14'
            "
            data-testid="tree-panel"
          >
            <!-- Дерево ленивое (V3-09): на пульте «/» начальный бандл его не тянет. -->
            @defer {
              <els-workflow-tree
                [folders]="store.folders()"
                [selectedWorkflowId]="store.activeWorkflowId()"
                (selectWorkflow)="onSelectWorkflow($event)"
                (createFolder)="dialogs.openCreateFolder()"
                (openCatalog)="dialogs.openCatalog()"
                (createWorkflow)="dialogs.openCreateWorkflow()"
                (renameWorkflow)="dialogs.openRenameWorkflow($event.id, $event.name)"
                (archiveWorkflow)="onArchiveWorkflow($event)"
                (exportWorkflow)="exportWorkflowById($event)"
              />
            }
          </aside>
        }

        <main id="main-content" tabindex="-1" class="relative flex-1 min-w-0 overflow-hidden">
          <router-outlet />
        </main>

        @if (phone.open()) {
          @if (!phoneDocked() && !mobile()) {
            <button
              type="button"
              class="absolute inset-0 z-30 bg-black/40"
              [attr.aria-label]="'PHONE.HIDE' | translate"
              data-testid="phone-backdrop"
              (click)="phone.toggle(false)"
            ></button>
          }
          <aside
            [attr.aria-label]="'PHONE.TITLE' | translate"
            data-testid="phone-panel"
            [attr.data-mode]="phoneDocked() ? 'docked' : mobile() ? 'fullscreen' : 'overlay'"
            [class]="
              phoneDocked()
                ? 'flex w-[452px] shrink-0 items-center justify-center border-l border-[var(--el-border)] px-4 py-4'
                : mobile()
                  ? 'fixed inset-0 z-50 flex'
                  : 'absolute inset-y-0 right-0 z-40 flex w-[452px] max-w-full items-center justify-center p-4'
            "
          >
            <div
              class="h-full w-full"
              [class.max-w-[420px]]="!mobile()"
              [class.max-h-[900px]]="!mobile()"
            >
              <!-- Пульт ленивый: чат, экраны настроек/узлов не попадают в начальный бандл. -->
              @defer (on immediate) {
                <els-phone-console [bare]="mobile()" [closable]="!phoneDocked()" />
              }
            </div>
          </aside>
        }
      </div>

      <nav
        [attr.aria-label]="'NAV.MAIN_LABEL' | translate"
        class="flex shrink-0 items-stretch justify-around border-t border-[var(--el-border)] bg-[var(--el-bg-surface)] sm:hidden"
        data-testid="bottom-nav"
      >
        @for (item of navItems; track item.path) {
          <a
            [routerLink]="item.path"
            routerLinkActive="text-[var(--el-accent)]"
            [routerLinkActiveOptions]="{ exact: item.exact }"
            class="relative flex min-w-0 flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] text-[var(--el-text-muted)] no-underline"
            [attr.data-testid]="'bottom-' + item.testId"
          >
            <span aria-hidden="true" class="text-base leading-none">{{ item.icon }}</span>
            <span class="max-w-full truncate">{{ item.labelKey | translate }}</span>
            @if (item.path === '/alerts' && store.openAlertsCount() > 0) {
              <span
                class="absolute right-1/4 top-0.5 rounded-full bg-[var(--el-danger)] px-1 text-[9px] font-semibold leading-4 text-white"
              >
                {{ store.openAlertsCount() }}
              </span>
            }
          </a>
        }
        <button
          type="button"
          class="flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px]"
          [class]="phone.open() ? 'text-[var(--el-accent)]' : 'text-[var(--el-text-muted)]'"
          [attr.aria-pressed]="phone.open()"
          data-testid="bottom-phone-toggle"
          (click)="phone.toggle()"
        >
          <span aria-hidden="true" class="text-base leading-none">💬</span>
          <span>{{ 'PHONE.TITLE' | translate }}</span>
        </button>
        <button
          type="button"
          class="flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] text-[var(--el-text-muted)]"
          [attr.aria-pressed]="treeOpen()"
          data-testid="bottom-tree-toggle"
          (click)="toggleTree()"
        >
          <span aria-hidden="true" class="text-base leading-none">☰</span>
          <span>{{ 'NAV.TREE' | translate }}</span>
        </button>
      </nav>

      @if (store.toastMessage(); as toast) {
        <div
          role="status"
          aria-live="polite"
          class="fixed bottom-4 right-4 z-50 rounded-[var(--el-radius)] border px-3 py-2 text-xs shadow-lg"
          [class]="
            toast.kind === 'error'
              ? 'border-[var(--el-danger)] bg-[var(--el-bg-overlay)] text-[var(--el-danger)]'
              : 'border-[var(--el-border)] bg-[var(--el-bg-overlay)] text-[var(--el-text)]'
          "
        >
          {{ toast.text }}
        </div>
      }
    </div>
  `,
})
export class App {
  readonly store = inject(ShellStoreService);
  readonly realtime = inject(RealtimeService);
  readonly dialogs = inject(DialogsService);
  readonly phone = inject(PhoneConsoleService);
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  private readonly doc = inject(DOCUMENT);

  private readonly topBar = viewChild(TopBarComponent);
  private readonly destroyRef = inject(DestroyRef);
  readonly navItems = NAV_ITEMS;

  private readonly url = signal(this.router.url);
  readonly onWorkflowsRoute = computed(() => /^\/(workflows|routines)(\/|$|\?)/.test(this.url()));
  private readonly desktop = signal(this.matchesDesktop());
  /** На `/workflows*` (десктоп) дерево — колонка рядом с холстом, иначе — выезжающая панель. */
  readonly treeDocked = computed(() => this.onWorkflowsRoute() && this.desktop());
  readonly treeOpen = signal(false);
  readonly phoneDocked = signal(this.matches(PHONE_DOCK_QUERY));
  /** Настоящий телефон (< 640 px): пульт — во весь экран без корпуса. */
  readonly mobile = computed(() => !this.desktop());
  private routeSeen = false;

  constructor() {
    this.store.init();
    this.phone.open.set(this.phoneDocked());
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((e) => {
        const wasWorkflows = this.onWorkflowsRoute();
        this.url.set(e.urlAfterRedirects);
        // V3-11a: навигация переносит контекст в чат пульта (фокус узла уточняет холст).
        void this.store.setConsoleContext(consoleContextFromUrl(e.urlAfterRedirects));
        this.desktop.set(this.matchesDesktop());
        // Колонка дерева раскрывается при входе в `/workflows*`, при уходе — панель закрывается;
        // внутри раздела (переход между сценариями) выбор пользователя сохраняется.
        if (!this.routeSeen || wasWorkflows !== this.onWorkflowsRoute()) {
          this.treeOpen.set(this.treeDocked());
        }
        this.routeSeen = true;
        // Вне закреплённого режима пульт не перекрывает новый экран после навигации.
        if (!this.phoneDocked() && !this.mobile()) this.phone.toggle(false);
      });
  }

  toggleTree(): void {
    this.desktop.set(this.matchesDesktop());
    this.treeOpen.update((open) => !open);
  }

  @HostListener('window:resize')
  onResize(): void {
    this.desktop.set(this.matchesDesktop());
    const docked = this.matches(PHONE_DOCK_QUERY);
    if (docked !== this.phoneDocked()) {
      this.phoneDocked.set(docked);
      this.phone.open.set(docked);
    }
  }

  private matchesDesktop(): boolean {
    return this.matches(DESKTOP_QUERY);
  }

  private matches(query: string): boolean {
    const view = this.doc.defaultView;
    return view?.matchMedia ? view.matchMedia(query).matches : true;
  }

  @HostListener('document:keydown', ['$event'])
  onGlobalKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      this.dialogs.openCreateWorkflow();
    } else if (event.key === '/') {
      event.preventDefault();
      this.topBar()?.focusNodeSearch();
    }
  }

  onSelectWorkflow(workflowId: string): void {
    if (!this.treeDocked()) this.treeOpen.set(false);
    void this.router.navigate(['/workflows', workflowId]);
  }

  onNodeSelected(item: NodeCatalogItem): void {
    void this.dialogs.addNodeToDraftOrInspect(item);
  }

  async onExportCurrent(): Promise<void> {
    const id = this.store.activeWorkflowId();
    if (!id) return;
    await this.exportWorkflowById(id);
  }

  async exportWorkflowById(workflowId: string): Promise<void> {
    try {
      const bundle = await this.store.exportWorkflowBundle(workflowId);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = this.doc.createElement('a');
      anchor.href = url;
      anchor.download = `${bundle.workflow.slug}.elsync.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      this.store.notify(this.translate.instant('COMMON.EXPORT_SUCCESS'));
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }

  async onArchiveWorkflow(workflowId: string): Promise<void> {
    try {
      await this.api.archiveWorkflow(workflowId);
      await this.store.refreshTree();
      if (this.store.activeWorkflowId() === workflowId) {
        await this.store.loadWorkflow(workflowId);
      }
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }
}
