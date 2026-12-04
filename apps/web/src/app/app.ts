import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  HostListener,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from './core/api.service';
import { RealtimeService } from './core/realtime.service';
import { consoleContextFromUrl } from './core/console-context';
import { PhoneConsoleService } from './core/phone-console.service';
import { ShellStoreService } from './core/shell-store.service';
import { WorkflowExportService } from './core/workflow-export.service';
import { DialogsService } from './dialogs/dialogs.service';
import { PhoneConsoleComponent } from './features/phone/phone-console.component';
import { WorkflowTreeComponent } from './layout/workflow-tree/workflow-tree.component';
import { TopBarComponent } from './layout/top-bar/top-bar.component';
import { apiErrorMessage } from './core/api-error';

/** Пункт левого навигатора (§16.1, V3-11b): SVG-иконка (пути 24×24, обводка) + подпись + подсказка. */
interface NavItem {
  path: string;
  /** `d` путей иконки в стиле обводки 24×24. */
  icon: readonly string[];
  labelKey: string;
  hintKey: string;
  testId: string;
  exact: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  {
    path: '/',
    icon: ['M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z'],
    labelKey: 'NAV.OVERVIEW',
    hintKey: 'NAV.HINT.OVERVIEW',
    testId: 'nav-console',
    exact: true,
  },
  {
    path: '/workflows',
    icon: ['M3 4h6v6H3z', 'M15 14h6v6h-6z', 'M9 7h4a3 3 0 0 1 3 3v4'],
    labelKey: 'NAV.WORKFLOWS',
    hintKey: 'NAV.HINT.WORKFLOWS',
    testId: 'nav-workflows',
    exact: false,
  },
  {
    path: '/alerts',
    icon: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
    labelKey: 'NAV.ALERTS',
    hintKey: 'NAV.HINT.ALERTS',
    testId: 'nav-alerts',
    exact: false,
  },
  {
    path: '/devices',
    icon: ['M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z', 'M11 18h2'],
    labelKey: 'NAV.DEVICES',
    hintKey: 'NAV.HINT.DEVICES',
    testId: 'nav-devices',
    exact: false,
  },
  {
    path: '/archive',
    icon: ['M3 4h18v4H3zM5 8v12h14V8M10 12h4'],
    labelKey: 'NAV.ARCHIVE',
    hintKey: 'NAV.HINT.ARCHIVE',
    testId: 'nav-archive',
    exact: false,
  },
  {
    path: '/publications',
    icon: [
      'M6 3v12',
      'M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
      'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
      'M18 9c0 6-12 3-12 9',
    ],
    labelKey: 'NAV.PUBLICATIONS',
    hintKey: 'NAV.HINT.PUBLICATIONS',
    testId: 'nav-publications',
    exact: false,
  },
  {
    path: '/settings',
    icon: ['M4 7h9M17 7h3M15 5v4', 'M4 17h3M11 17h9M9 15v4'],
    labelKey: 'NAV.SETTINGS',
    hintKey: 'NAV.HINT.SETTINGS',
    testId: 'nav-settings',
    exact: false,
  },
];

/** V3-11b: свёрнутая/развёрнутая левая панель запоминается между сессиями. */
const NAV_COLLAPSED_KEY = 'els.nav.collapsed';
/**
 * С этой ширины панель по умолчанию развёрнута (подписи рядом с иконками). В редакторе сценария
 * (холст) по умолчанию свёрнута — место отдаётся графу, как в n8n / Figma.
 */
const NAV_EXPANDED_QUERY = '(min-width: 1440px)';

/** Ширина, начиная с которой дерево сценариев встаёт колонкой (иначе — выезжающая панель). */
const DESKTOP_QUERY = '(min-width: 640px)';
/** V3-11a: с этой ширины пульт-«телефон» закреплён колонкой справа, ниже — выезжает поверх. */
const PHONE_DOCK_QUERY = '(min-width: 1280px)';

/**
 * Корневая оболочка elsync (§16.1, V3-09, V3-11b): строка статуса, левый навигатор (панель с
 * подписями `w-52`, сворачивается в рейку «иконка + подпись» `72px`) +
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
        [openAlertsCount]="store.openAlertsCount()"
        [phoneOpen]="phone.open()"
        [devicesCount]="store.devicesCount()"
        [tokenBudget]="store.tokenBudget()"
        [workers]="store.workers()"
        [processRole]="store.processRole()"
        (togglePhone)="phone.toggle()"
      />

      <div class="relative flex flex-1 min-h-0 overflow-hidden">
        <nav
          [attr.aria-label]="'NAV.MAIN_LABEL' | translate"
          class="hidden shrink-0 flex-col gap-0.5 border-r border-[var(--el-border)] bg-[var(--el-bg-surface)] py-2 transition-[width] sm:flex"
          [class.w-52]="!navCollapsed()"
          [class.px-2]="!navCollapsed()"
          [class.w-[72px]]="navCollapsed()"
          [class.px-1.5]="navCollapsed()"
          [attr.data-collapsed]="navCollapsed()"
          data-testid="nav-rail"
        >
          @for (item of navItems; track item.path) {
            <div
              class="relative flex"
              [class.flex-col]="navCollapsed()"
              [class.items-center]="!navCollapsed()"
            >
              <a
                [routerLink]="item.path"
                routerLinkActive="!bg-[rgba(47,129,247,0.14)] !text-[var(--el-text)]"
                [routerLinkActiveOptions]="{ exact: item.exact }"
                class="relative flex min-w-0 flex-1 items-center rounded-lg text-[var(--el-text-muted)] no-underline hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
                [class.gap-3]="!navCollapsed()"
                [class.px-3]="!navCollapsed()"
                [class.py-2]="!navCollapsed()"
                [class.flex-col]="navCollapsed()"
                [class.gap-1]="navCollapsed()"
                [class.py-2.5]="navCollapsed()"
                [attr.aria-label]="item.labelKey | translate"
                [attr.title]="item.hintKey | translate"
                [attr.data-testid]="item.testId"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  class="h-5 w-5 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  @for (d of item.icon; track $index) {
                    <path [attr.d]="d" />
                  }
                </svg>
                <span
                  class="truncate"
                  [class.text-[13px]]="!navCollapsed()"
                  [class.font-medium]="!navCollapsed()"
                  [class.text-[10px]]="navCollapsed()"
                  [class.leading-none]="navCollapsed()"
                  [class.max-w-full]="navCollapsed()"
                  >{{ item.labelKey | translate }}</span
                >
                @if (item.path === '/alerts' && store.openAlertsCount() > 0) {
                  <span
                    class="rounded-full bg-[var(--el-danger)] px-1.5 text-[10px] font-semibold leading-4 text-white"
                    [class.ml-auto]="!navCollapsed()"
                    [class.absolute]="navCollapsed()"
                    [class.right-2]="navCollapsed()"
                    [class.top-1]="navCollapsed()"
                    data-testid="nav-alerts-badge"
                  >
                    {{ store.openAlertsCount() }}
                  </span>
                }
              </a>
              @if (item.path === '/workflows') {
                <button
                  type="button"
                  class="flex items-center justify-center rounded-md text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
                  [class]="navCollapsed() ? 'mx-auto h-6 w-10' : 'absolute right-1 h-7 w-7'"
                  [attr.aria-pressed]="treeOpen()"
                  [attr.aria-label]="'NAV.TREE_TOGGLE' | translate"
                  [attr.title]="'NAV.TREE_TOGGLE' | translate"
                  data-testid="tree-toggle"
                  (click)="toggleTree()"
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    class="h-3.5 w-3.5 fill-current"
                    [class.rotate-180]="treeOpen()"
                  >
                    <path
                      d="M6.2 4.2a.75.75 0 0 1 1.06 0l3.27 3.27a.75.75 0 0 1 0 1.06L7.26 11.8a.75.75 0 1 1-1.06-1.06L8.94 8 6.2 5.26a.75.75 0 0 1 0-1.06Z"
                    />
                  </svg>
                </button>
              }
            </div>
          }

          <span class="flex-1"></span>
          <button
            type="button"
            class="flex items-center gap-2 rounded-lg px-3 py-2 text-[12px] text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
            [class.justify-center]="navCollapsed()"
            [attr.aria-pressed]="!navCollapsed()"
            [attr.aria-label]="(navCollapsed() ? 'NAV.EXPAND' : 'NAV.COLLAPSE') | translate"
            [attr.title]="(navCollapsed() ? 'NAV.EXPAND' : 'NAV.COLLAPSE') | translate"
            data-testid="nav-collapse"
            (click)="toggleNavCollapsed()"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              class="h-4 w-4 shrink-0"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M3 4h18v16H3z" />
              <path d="M9 4v16" />
              @if (navCollapsed()) {
                <path d="M13 10l2 2-2 2" />
              } @else {
                <path d="M16 10l-2 2 2 2" />
              }
            </svg>
            @if (!navCollapsed()) {
              <span>{{ 'NAV.COLLAPSE' | translate }}</span>
            }
          </button>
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
            [class]="treeDocked() ? '' : 'absolute inset-y-0 left-0 z-40 max-w-[85vw] shadow-2xl'"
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
                (createWorkflowIn)="dialogs.openCreateWorkflow({ folderId: $event })"
                (renameWorkflow)="dialogs.openRenameWorkflow($event.id, $event.name)"
                (archiveWorkflow)="onArchiveWorkflow($event)"
                (exportWorkflow)="exportWorkflowById($event)"
                (importWorkflow)="dialogs.openImportWorkflow()"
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
            class="relative flex min-w-0 flex-1 flex-col items-center gap-0.5 px-0 py-1.5 text-[9px] leading-tight tracking-[-0.04em] text-[var(--el-text-muted)] no-underline"
            [attr.data-testid]="'bottom-' + item.testId"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              class="h-5 w-5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              @for (d of item.icon; track $index) {
                <path [attr.d]="d" />
              }
            </svg>
            <span class="max-w-full truncate whitespace-nowrap text-center">{{
              item.labelKey | translate
            }}</span>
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
          class="flex min-w-0 flex-1 flex-col items-center gap-0.5 px-0 py-1.5 text-[9px] leading-tight tracking-[-0.04em]"
          [class]="phone.open() ? 'text-[var(--el-accent)]' : 'text-[var(--el-text-muted)]'"
          [attr.aria-pressed]="phone.open()"
          data-testid="bottom-phone-toggle"
          (click)="phone.toggle()"
        >
          <span aria-hidden="true" class="text-base leading-none">💬</span>
          <span class="whitespace-nowrap text-center">{{ 'PHONE.TITLE' | translate }}</span>
        </button>
        <button
          type="button"
          class="flex min-w-0 flex-1 flex-col items-center gap-0.5 px-0 py-1.5 text-[9px] leading-tight tracking-[-0.04em] text-[var(--el-text-muted)]"
          [attr.aria-pressed]="treeOpen()"
          data-testid="bottom-tree-toggle"
          (click)="toggleTree()"
        >
          <span aria-hidden="true" class="text-base leading-none">☰</span>
          <span class="whitespace-nowrap text-center">{{ 'NAV.TREE' | translate }}</span>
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
  private readonly exporter = inject(WorkflowExportService);
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  private readonly doc = inject(DOCUMENT);

  private readonly destroyRef = inject(DestroyRef);
  readonly navItems = NAV_ITEMS;

  private readonly url = signal(this.router.url);
  readonly onWorkflowsRoute = computed(() => /^\/(workflows|routines)(\/|$|\?)/.test(this.url()));
  private readonly desktop = signal(this.matchesDesktop());
  /** На `/workflows*` (десктоп) дерево — колонка рядом с холстом, иначе — выезжающая панель. */
  readonly treeDocked = computed(() => this.onWorkflowsRoute() && this.desktop());
  readonly treeOpen = signal(false);
  /** Явный выбор пользователя (localStorage); null — по умолчанию от экрана и ширины. */
  private readonly navPreference = signal<boolean | null>(this.savedNavPreference());
  private readonly navWide = signal(this.matches(NAV_EXPANDED_QUERY));
  readonly onWorkflowEditor = computed(() => /^\/(workflows|routines)\/[^/?#]+/.test(this.url()));
  readonly navCollapsed = computed(
    () => this.navPreference() ?? (this.onWorkflowEditor() || !this.navWide()),
  );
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

  toggleNavCollapsed(): void {
    const next = !this.navCollapsed();
    this.navPreference.set(next);
    try {
      this.doc.defaultView?.localStorage.setItem(NAV_COLLAPSED_KEY, String(next));
    } catch {
      // localStorage недоступен (приватный режим) — выбор живёт до перезагрузки.
    }
  }

  private savedNavPreference(): boolean | null {
    try {
      const saved = this.doc.defaultView?.localStorage.getItem(NAV_COLLAPSED_KEY);
      if (saved === 'true' || saved === 'false') return saved === 'true';
    } catch {
      // нет доступа к localStorage — значение по экрану и ширине окна
    }
    return null;
  }

  toggleTree(): void {
    this.desktop.set(this.matchesDesktop());
    this.treeOpen.update((open) => !open);
  }

  @HostListener('window:resize')
  onResize(): void {
    this.desktop.set(this.matchesDesktop());
    this.navWide.set(this.matches(NAV_EXPANDED_QUERY));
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
      // V3-11b: «/» — каталог узлов с поиском (раньше — выпадающие списки в шапке).
      event.preventDefault();
      void this.dialogs.openCatalog();
    }
  }

  onSelectWorkflow(workflowId: string): void {
    if (!this.treeDocked()) this.treeOpen.set(false);
    void this.router.navigate(['/workflows', workflowId]);
  }

  exportWorkflowById(workflowId: string): Promise<void> {
    return this.exporter.exportToFile(workflowId);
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
