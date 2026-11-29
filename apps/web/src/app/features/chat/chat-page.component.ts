import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { ChatThread } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { ChatPanelComponent } from './chat-panel.component';

/** Отдельный экран «Чат» со списком тредов и рабочей областью переписки (§14.8). */
@Component({
  selector: 'els-chat-page',
  imports: [TranslatePipe, ChatPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="flex h-full bg-[var(--el-bg-canvas)] text-[var(--el-text)]">
      <div
        class="flex w-64 shrink-0 flex-col border-r border-[var(--el-border)] bg-[var(--el-bg-surface)]"
      >
        <div
          class="flex items-center justify-between border-b border-[var(--el-border)] px-3 py-2.5"
        >
          <h1 class="text-xs font-semibold uppercase tracking-wide text-[var(--el-text-muted)]">
            {{ 'CHAT.THREADS_TITLE' | translate }}
          </h1>
          <button
            type="button"
            class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1 text-xs font-medium text-white"
            (click)="startNewThread()"
          >
            {{ 'CHAT.NEW_THREAD' | translate }}
          </button>
        </div>

        <ul class="flex-1 overflow-y-auto p-2 flex flex-col gap-1" role="list">
          @for (thread of threads(); track thread.id) {
            <li>
              <button
                type="button"
                class="flex w-full flex-col gap-0.5 rounded-[var(--el-radius)] border px-2.5 py-2 text-left text-xs"
                [class.border-[var(--el-accent)]]="activeThread()?.id === thread.id"
                [class.bg-[rgba(47,129,247,0.14)]]="activeThread()?.id === thread.id"
                [class.border-transparent]="activeThread()?.id !== thread.id"
                (click)="activeThread.set(thread)"
              >
                <span class="truncate font-medium text-[var(--el-text)]">{{ thread.title }}</span>
                <span class="text-[10px] text-[var(--el-text-muted)]">{{ thread.mode }}</span>
              </button>
            </li>
          } @empty {
            <li class="px-2 py-4 text-xs text-[var(--el-text-muted)]">
              {{ 'CHAT.EMPTY_THREADS' | translate }}
            </li>
          }
        </ul>
      </div>

      <div class="flex-1 min-w-0">
        <els-chat-panel
          [thread]="activeThread()"
          (threadCreated)="onThreadCreated($event)"
          (threadUpdated)="onThreadUpdated($event)"
        />
      </div>
    </section>
  `,
})
export class ChatPageComponent {
  private readonly api = inject(ApiService);

  readonly threads = signal<ChatThread[]>([]);
  readonly activeThread = signal<ChatThread | null>(null);

  constructor() {
    void this.loadThreads();
  }

  async loadThreads(): Promise<void> {
    try {
      const list = await this.api.listChatThreads();
      this.threads.set(list);
      if (!this.activeThread() && list[0]) {
        this.activeThread.set(list[0]);
      }
    } catch {
      this.threads.set([]);
    }
  }

  startNewThread(): void {
    this.activeThread.set(null);
  }

  onThreadCreated(thread: ChatThread): void {
    this.threads.update((prev) => [thread, ...prev]);
    this.activeThread.set(thread);
  }

  onThreadUpdated(thread: ChatThread): void {
    this.threads.update((prev) => prev.map((item) => (item.id === thread.id ? thread : item)));
    if (this.activeThread()?.id === thread.id) {
      this.activeThread.set(thread);
    }
  }
}
