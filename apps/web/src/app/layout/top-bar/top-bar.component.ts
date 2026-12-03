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
import { RouterLink, RouterLinkActive } from '@angular/router';
import type { ElementCatalogItem } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { I18nService } from '../../core/i18n.service';
import type { CoreUiStatus } from '../../core/shell-store.service';

/** Верхняя панель оболочки: статус ядра, экспорт/импорт, дропдауны элементов, навигация и язык (§14.2). */
@Component({
  selector: 'els-top-bar',
  imports: [MatMenuModule, RouterLink, RouterLinkActive, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header
      class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-xs text-[var(--el-text)]"
    >
      <div class="flex flex-wrap items-center gap-2">
        <a
          routerLink="/routines"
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

        @if (tenantId(); as tenant) {
          <span
            class="inline-flex items-center rounded-full border border-[var(--el-border)] px-2 py-1 font-mono text-[11px] text-[var(--el-text-muted)]"
            [attr.title]="'APP.TENANT.HINT' | translate"
            data-testid="tenant-badge"
          >
            {{ 'APP.TENANT.LABEL' | translate: { tenant } }}
          </span>
        }

        <div class="flex items-center gap-1 border-l border-[var(--el-border)] pl-2">
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)] disabled:opacity-45"
            [disabled]="!activeRoutineId()"
            (click)="exportCurrent.emit()"
          >
            {{ 'TOPBAR.EXPORT' | translate }}
          </button>
          <button
            type="button"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
            (click)="importRoutine.emit()"
          >
            {{ 'TOPBAR.IMPORT' | translate }}
          </button>
        </div>

        <div class="flex items-center gap-1 border-l border-[var(--el-border)] pl-2">
          <button
            #sourcesTrigger="matMenuTrigger"
            type="button"
            [matMenuTriggerFor]="sourcesMenu"
            (menuOpened)="resetSearch('SOURCE')"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
          >
            {{ 'TOPBAR.SOURCES' | translate }} ▾
          </button>
          <mat-menu #sourcesMenu="matMenu">
            <div class="px-2 pb-1.5 pt-1" (click)="$event.stopPropagation()">
              <label for="search-sources" class="visually-hidden">
                {{ 'TOPBAR.SEARCH_ELEMENTS' | translate }}
              </label>
              <input
                #sourcesSearchInput
                id="search-sources"
                type="search"
                [value]="sourceSearch()"
                (input)="sourceSearch.set(readInput($event))"
                (keydown)="$event.stopPropagation()"
                [placeholder]="'TOPBAR.SEARCH_ELEMENTS' | translate"
                class="w-56 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
              />
            </div>
            @for (item of filteredSources(); track item.manifest.key) {
              <button mat-menu-item type="button" (click)="selectElement.emit(item)">
                <span class="flex items-center justify-between gap-2 text-xs">
                  <span>{{ i18n.localizedText(item.manifest.name, item.manifest.key) }}</span>
                  <span class="rounded border border-[var(--el-border)] px-1 text-[10px]">
                    {{ 'STATUS.' + item.status | translate }}
                  </span>
                </span>
              </button>
            } @empty {
              <div class="px-3 py-2 text-xs text-[var(--el-text-muted)]">
                {{ 'TOPBAR.NO_ELEMENTS' | translate }}
              </div>
            }
          </mat-menu>

          <button
            type="button"
            [matMenuTriggerFor]="manipulatorsMenu"
            (menuOpened)="resetSearch('MANIPULATOR')"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
          >
            {{ 'TOPBAR.MANIPULATORS' | translate }} ▾
          </button>
          <mat-menu #manipulatorsMenu="matMenu">
            <div class="px-2 pb-1.5 pt-1" (click)="$event.stopPropagation()">
              <label for="search-manipulators" class="visually-hidden">
                {{ 'TOPBAR.SEARCH_ELEMENTS' | translate }}
              </label>
              <input
                id="search-manipulators"
                type="search"
                [value]="manipulatorSearch()"
                (input)="manipulatorSearch.set(readInput($event))"
                (keydown)="$event.stopPropagation()"
                [placeholder]="'TOPBAR.SEARCH_ELEMENTS' | translate"
                class="w-56 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
              />
            </div>
            @for (item of filteredManipulators(); track item.manifest.key) {
              <button mat-menu-item type="button" (click)="selectElement.emit(item)">
                <span class="flex items-center justify-between gap-2 text-xs">
                  <span>{{ i18n.localizedText(item.manifest.name, item.manifest.key) }}</span>
                  <span class="rounded border border-[var(--el-border)] px-1 text-[10px]">
                    {{ 'STATUS.' + item.status | translate }}
                  </span>
                </span>
              </button>
            } @empty {
              <div class="px-3 py-2 text-xs text-[var(--el-text-muted)]">
                {{ 'TOPBAR.NO_ELEMENTS' | translate }}
              </div>
            }
          </mat-menu>

          <button
            type="button"
            [matMenuTriggerFor]="receiversMenu"
            (menuOpened)="resetSearch('RECEIVER')"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 hover:border-[var(--el-accent)]"
          >
            {{ 'TOPBAR.RECEIVERS' | translate }} ▾
          </button>
          <mat-menu #receiversMenu="matMenu">
            <div class="px-2 pb-1.5 pt-1" (click)="$event.stopPropagation()">
              <label for="search-receivers" class="visually-hidden">
                {{ 'TOPBAR.SEARCH_ELEMENTS' | translate }}
              </label>
              <input
                id="search-receivers"
                type="search"
                [value]="receiverSearch()"
                (input)="receiverSearch.set(readInput($event))"
                (keydown)="$event.stopPropagation()"
                [placeholder]="'TOPBAR.SEARCH_ELEMENTS' | translate"
                class="w-56 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
              />
            </div>
            @for (item of filteredReceivers(); track item.manifest.key) {
              <button mat-menu-item type="button" (click)="selectElement.emit(item)">
                <span class="flex items-center justify-between gap-2 text-xs">
                  <span>{{ i18n.localizedText(item.manifest.name, item.manifest.key) }}</span>
                  <span class="rounded border border-[var(--el-border)] px-1 text-[10px]">
                    {{ 'STATUS.' + item.status | translate }}
                  </span>
                </span>
              </button>
            } @empty {
              <div class="px-3 py-2 text-xs text-[var(--el-text-muted)]">
                {{ 'TOPBAR.NO_ELEMENTS' | translate }}
              </div>
            }
          </mat-menu>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <nav [attr.aria-label]="'NAV.MAIN_LABEL' | translate" class="flex items-center gap-1">
          <a
            routerLink="/routines"
            routerLinkActive="border-[var(--el-accent)] text-[var(--el-text)] bg-[rgba(47,129,247,0.14)]"
            class="rounded-[var(--el-radius)] border border-transparent px-2.5 py-1 text-xs text-[var(--el-text-muted)] no-underline hover:text-[var(--el-text)]"
          >
            {{ 'NAV.CANVAS' | translate }}
          </a>
          <a
            routerLink="/chat"
            routerLinkActive="border-[var(--el-accent)] text-[var(--el-text)] bg-[rgba(47,129,247,0.14)]"
            class="rounded-[var(--el-radius)] border border-transparent px-2.5 py-1 text-xs text-[var(--el-text-muted)] no-underline hover:text-[var(--el-text)]"
          >
            {{ 'NAV.CHAT' | translate }}
          </a>
          <a
            routerLink="/alerts"
            routerLinkActive="border-[var(--el-accent)] text-[var(--el-text)] bg-[rgba(47,129,247,0.14)]"
            class="inline-flex items-center gap-1 rounded-[var(--el-radius)] border border-transparent px-2.5 py-1 text-xs text-[var(--el-text-muted)] no-underline hover:text-[var(--el-text)]"
          >
            <span>{{ 'NAV.ALERTS' | translate }}</span>
            @if (openAlertsCount() > 0) {
              <span
                class="rounded-full bg-[var(--el-danger)] px-1.5 py-0.2 text-[10px] font-semibold text-white"
              >
                {{ openAlertsCount() }}
              </span>
            }
          </a>
          <a
            routerLink="/devices"
            routerLinkActive="border-[var(--el-accent)] text-[var(--el-text)] bg-[rgba(47,129,247,0.14)]"
            class="rounded-[var(--el-radius)] border border-transparent px-2.5 py-1 text-xs text-[var(--el-text-muted)] no-underline hover:text-[var(--el-text)]"
          >
            {{ 'NAV.DEVICES' | translate }}
          </a>
          <a
            routerLink="/settings"
            routerLinkActive="border-[var(--el-accent)] text-[var(--el-text)] bg-[rgba(47,129,247,0.14)]"
            class="rounded-[var(--el-radius)] border border-transparent px-2.5 py-1 text-xs text-[var(--el-text-muted)] no-underline hover:text-[var(--el-text)]"
          >
            {{ 'NAV.SETTINGS' | translate }}
          </a>
        </nav>

        <button
          type="button"
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1 text-xs hover:border-[var(--el-accent)]"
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
          class="rounded-[var(--el-radius)] border border-[var(--el-accent)] bg-[rgba(47,129,247,0.14)] px-2.5 py-1 text-xs font-medium text-[var(--el-text)] hover:bg-[rgba(47,129,247,0.25)]"
          (click)="addElement.emit()"
        >
          {{ 'TOPBAR.ADD_ELEMENT' | translate }}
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
  readonly activeRoutineId = input<string | null>(null);
  /** V3-05: активный tenant (`owner`); null — ещё неизвестен (нет связи с ядром). */
  readonly tenantId = input<string | null>(null);
  readonly sources = input<ElementCatalogItem[]>([]);
  readonly manipulators = input<ElementCatalogItem[]>([]);
  readonly receivers = input<ElementCatalogItem[]>([]);
  readonly openAlertsCount = input(0);
  readonly chatDrawerOpen = input(false);

  readonly exportCurrent = output();
  readonly importRoutine = output();
  readonly selectElement = output<ElementCatalogItem>();
  readonly addElement = output();
  readonly toggleChatDrawer = output();

  readonly sourceSearch = signal('');
  readonly manipulatorSearch = signal('');
  readonly receiverSearch = signal('');

  private readonly sourcesTrigger = viewChild<MatMenuTrigger>('sourcesTrigger');
  private readonly sourcesSearchInput =
    viewChild<ElementRef<HTMLInputElement>>('sourcesSearchInput');

  readonly filteredSources = computed(() => this.filterItems(this.sources(), this.sourceSearch()));
  readonly filteredManipulators = computed(() =>
    this.filterItems(this.manipulators(), this.manipulatorSearch()),
  );
  readonly filteredReceivers = computed(() =>
    this.filterItems(this.receivers(), this.receiverSearch()),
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

  resetSearch(kind: 'SOURCE' | 'MANIPULATOR' | 'RECEIVER'): void {
    if (kind === 'SOURCE') this.sourceSearch.set('');
    if (kind === 'MANIPULATOR') this.manipulatorSearch.set('');
    if (kind === 'RECEIVER') this.receiverSearch.set('');
  }

  focusElementSearch(): void {
    this.sourcesTrigger()?.openMenu();
    setTimeout(() => {
      this.sourcesSearchInput()?.nativeElement.focus();
    }, 0);
  }

  readInput(event: Event): string {
    return (event.target as HTMLInputElement | null)?.value ?? '';
  }

  switchLang(lang: 'ru' | 'en'): void {
    void this.i18n.setLang(lang);
  }

  private filterItems(items: ElementCatalogItem[], query: string): ElementCatalogItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => {
      const name = this.i18n.localizedText(item.manifest.name, item.manifest.key).toLowerCase();
      return name.includes(q) || item.manifest.key.toLowerCase().includes(q);
    });
  }
}
