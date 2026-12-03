import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { ChatThread, ConsoleSurface } from '@elsync/shared';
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
              <button
                type="button"
                class="rounded-full px-2 py-1 text-[var(--el-text-muted)] hover:text-[var(--el-text)]"
                [attr.aria-pressed]="phone.showTasks()"
                data-testid="phone-tasks-toggle"
                (click)="toggleTasks()"
              >
                {{ (phone.showTasks() ? 'PHONE.BACK_TO_CHAT' : 'PHONE.TASKS') | translate }}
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
            @if (phone.showTasks()) {
              <div class="flex shrink-0 items-center justify-between px-4 pb-1 text-[11px]">
                <span class="text-[var(--el-text-muted)]" data-testid="phone-tasks-count">
                  {{ 'PHONE.TASKS_COUNT' | translate: { count: phone.tasks().length } }}
                </span>
                <button
                  type="button"
                  class="rounded-full px-2 py-0.5 text-[var(--el-accent)] hover:brightness-125"
                  data-testid="phone-tasks-refresh"
                  (click)="phone.loadTasks()"
                >
                  {{ 'PHONE.TASKS_REFRESH' | translate }}
                </button>
              </div>
              @if (phone.tasksError()) {
                <p class="px-4 pb-1 text-[11px] text-[var(--el-danger)]" role="alert">
                  {{ 'PHONE.TASKS_ERROR' | translate }}
                </p>
              }
              <ul
                class="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
                role="list"
                data-testid="phone-tasks"
              >
                @for (task of phone.tasks(); track task.id) {
                  <li
                    class="mb-2 flex flex-col gap-1.5 rounded-xl border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2.5"
                    data-testid="phone-task"
                    [attr.data-status]="task.status"
                  >
                    <div class="flex items-center justify-between gap-2 text-[10px]">
                      <span
                        class="rounded-full border border-[var(--el-border)] px-1.5 py-0.5 font-mono text-[var(--el-text-muted)]"
                        >{{ 'PHONE.TASK_STATUS.' + task.status | translate }}</span
                      >
                      <span class="truncate font-mono text-[var(--el-text-muted)]">{{
                        task.branch ?? ''
                      }}</span>
                    </div>
                    <p class="line-clamp-3 break-words text-xs leading-snug text-[var(--el-text)]">
                      {{ taskText(task.prompt) }}
                    </p>
                    <div class="flex justify-end">
                      @if (confirmTaskId() === task.id) {
                        <button
                          type="button"
                          class="rounded-[var(--el-radius)] bg-[var(--el-danger)] px-2.5 py-1 text-[11px] font-medium text-white hover:brightness-110"
                          data-testid="phone-task-discard-confirm"
                          (click)="discardTask(task.id)"
                        >
                          {{ 'PHONE.TASK_DISCARD_CONFIRM' | translate }}
                        </button>
                      } @else {
                        <button
                          type="button"
                          class="rounded-[var(--el-radius)] border border-[var(--el-border)] px-2.5 py-1 text-[11px] text-[var(--el-text)] hover:border-[var(--el-danger)] hover:text-[var(--el-danger)]"
                          data-testid="phone-task-discard"
                          (click)="askDiscardTask(task.id)"
                        >
                          {{ 'PHONE.TASK_DISCARD' | translate }}
                        </button>
                      }
                    </div>
                  </li>
                } @empty {
                  <li class="px-3 py-6 text-center text-[11px] text-[var(--el-text-muted)]">
                    {{ 'PHONE.TASKS_EMPTY' | translate }}
                  </li>
                }
              </ul>
            } @else if (phone.showThreads()) {
              <div class="flex shrink-0 justify-end px-3 pb-1 text-[11px]">
                <button
                  type="button"
                  class="rounded-full px-2 py-0.5 text-[var(--el-accent)] hover:brightness-125"
                  [attr.aria-pressed]="phone.showArchived()"
                  data-testid="phone-archive-toggle"
                  (click)="phone.showArchived.update((v) => !v)"
                >
                  {{
                    (phone.showArchived() ? 'PHONE.SHOW_ACTIVE' : 'PHONE.SHOW_ARCHIVED')
                      | translate: { count: phone.archivedCount() }
                  }}
                </button>
              </div>
              <ul
                class="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
                role="list"
                data-testid="phone-threads"
              >
                @for (t of phone.sortedThreads(); track t.id) {
                  <li class="flex items-center gap-1">
                    <button
                      type="button"
                      class="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left hover:bg-[var(--el-bg-overlay)]"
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
                    <button
                      type="button"
                      class="shrink-0 rounded-full px-2 py-1 text-[10px] text-[var(--el-text-muted)] hover:text-[var(--el-text)]"
                      data-testid="phone-thread-archive"
                      (click)="archiveThread(t)"
                    >
                      {{
                        (t.archivedAt ? 'PHONE.THREAD_RESTORE' : 'PHONE.THREAD_ARCHIVE') | translate
                      }}
                    </button>
                    @if (confirmDeleteId() === t.id) {
                      <button
                        type="button"
                        class="shrink-0 rounded-full bg-[var(--el-danger)] px-2 py-1 text-[10px] font-medium text-white hover:brightness-110"
                        data-testid="phone-thread-delete-confirm"
                        (click)="deleteThread(t)"
                      >
                        {{ 'PHONE.THREAD_DELETE_CONFIRM' | translate }}
                      </button>
                    } @else {
                      <button
                        type="button"
                        class="shrink-0 rounded-full px-2 py-1 text-[10px] text-[var(--el-text-muted)] hover:text-[var(--el-danger)]"
                        data-testid="phone-thread-delete"
                        (click)="askDeleteThread(t.id)"
                      >
                        {{ 'PHONE.THREAD_DELETE' | translate }}
                      </button>
                    }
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
  /** Двойное подтверждение: id диалога/задачи, ожидающих второго клика. */
  readonly confirmDeleteId = signal<string | null>(null);
  readonly confirmTaskId = signal<string | null>(null);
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
    this.phone.showTasks.set(false);
    this.phone.showThreads.update((v) => !v);
  }

  toggleTasks(): void {
    const open = !this.phone.showTasks();
    this.phone.showThreads.set(false);
    this.phone.showTasks.set(open);
    this.confirmTaskId.set(null);
    if (open) void this.phone.loadTasks();
  }

  /** Первый клик просит подтверждение, второй — отбрасывает задачу. */
  askDiscardTask(id: string): void {
    this.confirmTaskId.set(id);
  }

  async discardTask(id: string): Promise<void> {
    this.confirmTaskId.set(null);
    try {
      await this.phone.discardTask(id);
    } catch {
      this.store.notify(this.translate.instant('COMMON.ERROR_GENERIC'), 'error');
    }
  }

  taskText(prompt: { text?: string }): string {
    return prompt.text ?? '';
  }

  askDeleteThread(id: string): void {
    this.confirmDeleteId.set(id);
  }

  async archiveThread(thread: ChatThread): Promise<void> {
    try {
      await this.phone.setThreadArchived(thread, thread.archivedAt === undefined);
    } catch {
      this.store.notify(this.translate.instant('COMMON.ERROR_GENERIC'), 'error');
    }
  }

  async deleteThread(thread: ChatThread): Promise<void> {
    this.confirmDeleteId.set(null);
    try {
      await this.phone.deleteThread(thread);
    } catch {
      this.store.notify(this.translate.instant('COMMON.ERROR_GENERIC'), 'error');
    }
  }

  openWorkflow(workflowId: string): void {
    void this.router.navigate(['/workflows', workflowId]);
  }
}
