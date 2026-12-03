import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import type { ConsoleSurface } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ConnectedModelsService } from '../../core/connected-models.service';
import { PhoneConsoleService, type PhoneTab } from '../../core/phone-console.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { ChatPanelComponent } from '../chat/chat-panel.component';
import { PhoneDataScreenComponent } from './phone-data-screen.component';
import { PhoneFrameComponent } from './phone-frame.component';
import { PhoneNodeScreenComponent } from './phone-node-screen.component';
import { PhoneSettingsScreenComponent } from './phone-settings-screen.component';

/** Подсказки пустого диалога по разделу системы (ключи i18n). */
const HINTS: Record<ConsoleSurface, readonly string[]> = {
  overview: [
    'CONSOLE.HINT_STATUS',
    'CONSOLE.HINT_SHOW_WORKFLOW',
    'CONSOLE.HINT_ALERTS',
    'CONSOLE.HINT_DRAFT',
  ],
  workflows: ['PHONE.HINT.WORKFLOWS_1', 'CONSOLE.HINT_DRAFT'],
  workflow: ['PHONE.HINT.WORKFLOW_1', 'PHONE.HINT.WORKFLOW_2'],
  node: ['PHONE.HINT.NODE_1', 'PHONE.HINT.NODE_2'],
  alerts: ['CONSOLE.HINT_ALERTS', 'PHONE.HINT.ALERTS_1'],
  devices: ['PHONE.HINT.DEVICES_1', 'PHONE.HINT.DEVICES_2'],
  archive: ['PHONE.HINT.ARCHIVE_1'],
  settings: ['PHONE.HINT.SETTINGS_1', 'PHONE.HINT.SETTINGS_2'],
  job: ['PHONE.HINT.JOB_1'],
};

/**
 * Пульт-«телефон» (V3-11a, spec §16.6): чат и пульт — одно целое. Вкладки: чат (всегда) +
 * экраны (узел, раздел настроек, данные). Контекст — из навигации, модели — только реально
 * подключённые. Тот же набор экранов будет рендерить устройство-пульт (`ConsoleRemoteCommand`).
 */
@Component({
  selector: 'els-phone-console',
  imports: [
    TranslatePipe,
    ChatPanelComponent,
    PhoneFrameComponent,
    PhoneNodeScreenComponent,
    PhoneSettingsScreenComponent,
    PhoneDataScreenComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full w-full' },
  template: `
    <els-phone-frame [coreStatus]="store.coreStatus()" [bare]="bare()">
      <div class="flex shrink-0 items-center gap-1 px-3 pb-2">
        <div
          class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          role="tablist"
          [attr.aria-label]="'PHONE.TABS_LABEL' | translate"
        >
          @for (tab of phone.tabs(); track tab.id) {
            <span
              class="flex shrink-0 items-center rounded-full text-[11px]"
              [class]="
                tab.id === phone.activeTabId()
                  ? 'bg-[var(--el-bg-overlay)] text-[var(--el-text)]'
                  : 'text-[var(--el-text-muted)] hover:text-[var(--el-text)]'
              "
            >
              <button
                type="button"
                role="tab"
                class="max-w-[9rem] truncate py-1 pl-3"
                [class.pr-3]="tab.id === 'chat'"
                [class.pr-1]="tab.id !== 'chat'"
                [attr.aria-selected]="tab.id === phone.activeTabId()"
                [attr.data-tab-id]="tab.id"
                data-testid="phone-tab"
                (click)="phone.activeTabId.set(tab.id)"
              >
                {{ tabLabel(tab) }}
              </button>
              @if (tab.id !== 'chat') {
                <button
                  type="button"
                  class="px-2 py-1 text-[var(--el-text-muted)] hover:text-[var(--el-text)]"
                  [attr.aria-label]="'PHONE.CLOSE_TAB' | translate: { tab: tabLabel(tab) }"
                  data-testid="phone-tab-close"
                  (click)="phone.closeTab(tab.id)"
                >
                  ×
                </button>
              }
            </span>
          }
        </div>
        @if (closable()) {
          <button
            type="button"
            class="shrink-0 rounded-full px-2 py-1 text-[var(--el-text-muted)] hover:text-[var(--el-text)]"
            [attr.aria-label]="'PHONE.HIDE' | translate"
            data-testid="phone-close"
            (click)="phone.toggle(false)"
          >
            ✕
          </button>
        }
      </div>

      <p
        class="flex shrink-0 items-center gap-1 truncate px-4 pb-2 text-[11px] text-[var(--el-text-muted)]"
        [attr.title]="'CONSOLE.READ_ONLY_HINT' | translate"
        data-testid="phone-context"
        [attr.data-surface]="phone.context().surface"
      >
        <span aria-hidden="true">●</span>
        <span class="truncate">{{ contextLabel() }}</span>
      </p>

      <div class="flex min-h-0 flex-1 flex-col border-t border-[var(--el-border)]" role="tabpanel">
        @let screen = phone.activeTab().screen;
        @switch (screen.kind) {
          @case ('chat') {
            <div class="flex shrink-0 items-center justify-between px-3 py-1.5 text-[11px]">
              <button
                type="button"
                class="rounded-full px-2 py-1 text-[var(--el-text-muted)] hover:text-[var(--el-text)]"
                [attr.aria-pressed]="phone.showThreads()"
                data-testid="phone-threads-toggle"
                (click)="toggleThreads()"
              >
                {{ (phone.showThreads() ? 'PHONE.BACK_TO_CHAT' : 'PHONE.THREADS') | translate }}
              </button>
              <span
                class="truncate px-2 text-[var(--el-text-muted)]"
                data-testid="phone-thread-title"
              >
                {{ phone.activeThread()?.title ?? ('PHONE.NEW_THREAD' | translate) }}
              </span>
              <button
                type="button"
                class="rounded-full px-2 py-1 text-[var(--el-accent)] hover:brightness-125"
                [attr.aria-label]="'CONSOLE.NEW_THREAD' | translate"
                data-testid="new-thread"
                (click)="phone.selectThread(null)"
              >
                ＋
              </button>
            </div>
            @if (phone.threadsError()) {
              <p
                class="px-4 pb-1 text-[11px] text-[var(--el-danger)]"
                role="alert"
                data-testid="console-threads-error"
              >
                {{ 'CONSOLE.THREADS_ERROR' | translate }}
              </p>
            }
            @if (phone.showThreads()) {
              <ul
                class="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
                role="list"
                data-testid="phone-threads"
              >
                @for (t of phone.sortedThreads(); track t.id) {
                  <li>
                    <button
                      type="button"
                      class="flex w-full flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left hover:bg-[var(--el-bg-overlay)]"
                      [class.bg-[var(--el-bg-overlay)]]="t.id === phone.activeThread()?.id"
                      data-testid="phone-thread"
                      (click)="phone.selectThread(t.id)"
                    >
                      <span class="w-full truncate text-xs text-[var(--el-text)]">{{
                        t.title
                      }}</span>
                      <span class="text-[10px] text-[var(--el-text-muted)]">{{
                        threadScope(t.routineId)
                      }}</span>
                    </button>
                  </li>
                } @empty {
                  <li class="px-3 py-6 text-center text-[11px] text-[var(--el-text-muted)]">
                    {{ 'PHONE.NO_THREADS' | translate }}
                  </li>
                }
              </ul>
            } @else {
              <div class="min-h-0 flex-1">
                <els-chat-panel
                  variant="phone"
                  [thread]="phone.activeThread()"
                  [contextWorkflowId]="phone.contextWorkflowId()"
                  [consoleContext]="phone.context()"
                  [hintKeys]="hints()"
                  (threadCreated)="phone.onThreadCreated($event)"
                  (threadUpdated)="phone.onThreadUpdated($event)"
                  (openWorkflowGraph)="openWorkflow($event)"
                  (openScreen)="phone.openScreen($event)"
                />
              </div>
            }
          }
          @case ('node') {
            @defer {
              <els-phone-node-screen
                class="min-h-0 flex-1 pt-3"
                [workflowId]="screen.workflowId"
                [nodeId]="screen.nodeId"
                [nodeKey]="screen.nodeKey"
                [title]="screen.title ?? null"
              />
            }
          }
          @case ('settings') {
            @defer {
              <els-phone-settings-screen class="min-h-0 flex-1 pt-3" [section]="screen.section" />
            }
          }
          @case ('data') {
            @defer {
              <els-phone-data-screen
                class="min-h-0 flex-1 pt-3"
                [title]="screen.title"
                [source]="screen.source"
              />
            }
          }
        }
      </div>
    </els-phone-frame>
  `,
})
export class PhoneConsoleComponent {
  readonly phone = inject(PhoneConsoleService);
  readonly store = inject(ShellStoreService);
  readonly models = inject(ConnectedModelsService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);

  /** Без корпуса — на настоящем телефоне (≤ 640 px). */
  readonly bare = input(false);
  /** Панель можно скрыть (выезжающий режим); закреплённая колонка — тоже. */
  readonly closable = input(true);

  readonly hints = computed(() => HINTS[this.phone.context().surface]);

  /** «Сценарий · Ч/б фото · Узел WhatsApp» / «Настройки · Провайдеры». */
  readonly contextLabel = computed(() => {
    const ctx = this.phone.context();
    const parts = [this.translate.instant('PHONE.SURFACE.' + ctx.surface) as string];
    if (ctx.workflowId) {
      const workflow = this.store.workflowOptions().find((w) => w.id === ctx.workflowId);
      parts.push(workflow?.name ?? ctx.workflowId.slice(0, 8));
    }
    if (ctx.nodeId) {
      parts.push(this.store.contextNodes().find((n) => n.id === ctx.nodeId)?.label ?? ctx.nodeId);
    }
    if (ctx.surface === 'settings' && ctx.section) {
      parts.push(this.translate.instant('SETTINGS.TAB.' + ctx.section) as string);
    }
    return parts.join(' · ');
  });

  constructor() {
    void this.phone.loadThreads();
    void this.models.ensureLoaded();
  }

  tabLabel(tab: PhoneTab): string {
    const screen = tab.screen;
    switch (screen.kind) {
      case 'chat':
        return this.translate.instant('PHONE.TAB_CHAT');
      case 'node':
        return (
          screen.title ??
          this.store.contextNodes().find((n) => n.id === screen.nodeId)?.label ??
          screen.nodeKey
        );
      case 'settings':
        return this.translate.instant('SETTINGS.TAB.' + screen.section);
      case 'data':
        return screen.title;
    }
  }

  threadScope(routineId: string | undefined): string {
    if (!routineId) return this.translate.instant('PHONE.SURFACE.overview');
    return (
      this.store.workflowOptions().find((w) => w.id === routineId)?.name ?? routineId.slice(0, 8)
    );
  }

  toggleThreads(): void {
    this.phone.showThreads.update((v) => !v);
  }

  openWorkflow(workflowId: string): void {
    void this.router.navigate(['/workflows', workflowId]);
  }
}
