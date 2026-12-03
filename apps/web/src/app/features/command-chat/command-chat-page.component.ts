import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import type { ChatThread } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { ChatPanelComponent } from '../chat/chat-panel.component';
import { WorkflowChatCardComponent } from './cards/workflow-chat-card.component';
import { ConsoleAttentionComponent } from './console-attention.component';
import { WorkflowGraphDrawerComponent } from './workflow-graph-drawer.component';

/**
 * Chat-First пульт управления — главный экран `/` (§16.2–16.3, V3-09). Строго Read-Only:
 * разговор в контексте PROJECT | WORKFLOW | NODE (строка статуса), переключатель тредов,
 * лента по центру с черновиками промптов и диффами FILE_WRITE. Холст сценария — вторичен.
 */
@Component({
  selector: 'els-command-chat-page',
  imports: [
    TranslatePipe,
    ChatPanelComponent,
    WorkflowChatCardComponent,
    ConsoleAttentionComponent,
    WorkflowGraphDrawerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex h-full flex-col bg-[var(--el-bg-canvas)] text-[var(--el-text)]"
      data-testid="command-chat-page"
    >
      <div
        class="flex flex-wrap items-center gap-2 border-b border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2"
      >
        <h1 class="text-xs font-semibold uppercase tracking-wide text-[var(--el-text-muted)]">
          {{ 'CONSOLE.TITLE' | translate }}
        </h1>
        <span
          class="inline-flex max-w-[14rem] items-center gap-1 truncate rounded-full border border-[var(--el-border)] px-2 py-0.5 text-[11px] text-[var(--el-text-muted)]"
          [attr.title]="'CONSOLE.READ_ONLY_HINT' | translate"
          data-testid="console-context-chip"
        >
          <span aria-hidden="true">🔒</span>
          <span class="truncate"
            >{{ 'STATUS_STRIP.SCOPE.' + context().scopeType | translate
            }}{{ contextDetail() ? ' · ' + contextDetail() : '' }}</span
          >
        </span>

        <div class="ml-auto flex min-w-0 items-center gap-2">
          <label for="console-thread" class="visually-hidden">
            {{ 'CONSOLE.THREAD_LABEL' | translate }}
          </label>
          <select
            id="console-thread"
            data-testid="thread-switcher"
            class="min-w-0 max-w-[14rem] rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
            [value]="activeThread()?.id ?? ''"
            (change)="onThreadPick($event)"
          >
            <option value="">{{ 'CONSOLE.NEW_THREAD_OPTION' | translate }}</option>
            @for (t of visibleThreads(); track t.id) {
              <option [value]="t.id" [selected]="t.id === activeThread()?.id">{{ t.title }}</option>
            }
          </select>
          <button
            type="button"
            class="shrink-0 rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1 text-xs font-medium text-white hover:brightness-110"
            data-testid="new-thread"
            (click)="startNewThread()"
          >
            {{ 'CONSOLE.NEW_THREAD' | translate }}
          </button>
        </div>
      </div>

      @if (loadError()) {
        <p
          class="border-b border-[var(--el-border)] px-3 py-1.5 text-xs text-[var(--el-danger)]"
          role="alert"
          data-testid="console-threads-error"
        >
          {{ 'CONSOLE.THREADS_ERROR' | translate }}
        </p>
      }

      <div class="relative flex min-h-0 flex-1">
        <div class="flex min-w-0 flex-1 flex-col">
          @if (contextWorkflowId(); as quickId) {
            <div
              class="border-b border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2"
              data-testid="console-quick-workflow"
            >
              <div class="mx-auto max-w-3xl">
                <els-workflow-chat-card [workflowId]="quickId" (showGraph)="openGraph($event)" />
              </div>
            </div>
          }
          <els-console-attention />
          <div class="min-h-0 flex-1">
            <els-chat-panel
              variant="console"
              [thread]="activeThread()"
              [contextWorkflowId]="contextWorkflowId()"
              (threadCreated)="onThreadCreated($event)"
              (threadUpdated)="onThreadUpdated($event)"
              (openWorkflowGraph)="openGraph($event)"
            />
          </div>
        </div>

        <!-- Вторичный холст (V3-10): @foblex/flow грузится лениво только при открытии графа. -->
        @defer (when graphWorkflowId()) {
          @if (graphWorkflowId(); as graphId) {
            <div
              class="fixed inset-0 z-40 md:static md:z-auto md:w-1/2 md:shrink-0 md:border-l md:border-[var(--el-border)]"
              data-testid="console-graph-pane"
            >
              <els-workflow-graph-drawer
                [workflowId]="graphId"
                (closed)="graphWorkflowId.set(null)"
              />
            </div>
          }
        }
      </div>
    </section>
  `,
})
export class CommandChatPageComponent {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);

  readonly threads = signal<ChatThread[]>([]);
  readonly activeThread = signal<ChatThread | null>(null);
  readonly loadError = signal(false);
  /** Сценарий во вторичном холсте справа; `null` — граф закрыт. */
  readonly graphWorkflowId = signal<string | null>(null);

  readonly context = this.store.consoleContext;
  /** `routineId` нового треда: сценарий контекста WORKFLOW/NODE, иначе без привязки. */
  readonly contextWorkflowId = computed(() =>
    this.context().scopeType === 'PROJECT' ? null : (this.context().workflowId ?? null),
  );

  /** Треды текущего контекста: PROJECT — все, WORKFLOW/NODE — привязанные к сценарию. */
  readonly visibleThreads = computed(() => {
    const workflowId = this.contextWorkflowId();
    const list = this.threads();
    return workflowId ? list.filter((t) => t.routineId === workflowId) : list;
  });

  /** Сценарий и узел контекста для чипа «🔒 Сценарий · Ч/б фото · Узел». */
  readonly contextDetail = computed(() => {
    const ctx = this.context();
    if (ctx.scopeType === 'PROJECT' || !ctx.workflowId) return '';
    const workflow = this.store.workflowOptions().find((w) => w.id === ctx.workflowId);
    const node =
      ctx.scopeType === 'NODE' && ctx.nodeId
        ? this.store.contextNodes().find((n) => n.id === ctx.nodeId)
        : undefined;
    return [workflow?.name ?? ctx.workflowId.slice(0, 8), node?.label].filter(Boolean).join(' · ');
  });

  constructor() {
    void this.loadThreads();

    // Смена контекста: активный тред должен принадлежать ему, иначе — первый подходящий/новый.
    effect(() => {
      const visible = this.visibleThreads();
      untracked(() => {
        const active = this.activeThread();
        if (active && visible.some((t) => t.id === active.id)) return;
        this.activeThread.set(visible[0] ?? null);
      });
    });
  }

  async loadThreads(): Promise<void> {
    try {
      this.threads.set(await this.api.listChatThreads());
      this.loadError.set(false);
    } catch {
      this.threads.set([]);
      this.loadError.set(true);
    }
  }

  onThreadPick(event: Event): void {
    const id = (event.target as HTMLSelectElement | null)?.value ?? '';
    this.activeThread.set(this.threads().find((t) => t.id === id) ?? null);
  }

  openGraph(workflowId: string): void {
    this.graphWorkflowId.set(workflowId);
  }

  startNewThread(): void {
    this.activeThread.set(null);
  }

  onThreadCreated(thread: ChatThread): void {
    this.activeThread.set(thread);
    this.threads.update((prev) => [thread, ...prev.filter((t) => t.id !== thread.id)]);
  }

  onThreadUpdated(thread: ChatThread): void {
    this.threads.update((prev) => prev.map((t) => (t.id === thread.id ? thread : t)));
    if (this.activeThread()?.id === thread.id) this.activeThread.set(thread);
  }
}
