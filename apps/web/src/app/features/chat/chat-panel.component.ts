import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatSelectModule } from '@angular/material/select';
import {
  nodeKindFromElementKind,
  type ChatMessage,
  type ChatMode,
  type ChatTarget,
  type ChatThread,
  type ConsoleContext,
  type ConsoleScreen,
  type DraftPrompt,
  type RealtimeRoom,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import {
  ConnectedModelsService,
  serializeChatTarget,
  type ChatTargetOption,
} from '../../core/connected-models.service';
import { RealtimeService } from '../../core/realtime.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { DialogsService } from '../../dialogs/dialogs.service';
import { VoiceButtonComponent } from '../../shared/voice-button/voice-button.component';
import { AgentJobSession } from '../agent-job/agent-job.session';
import { JobPublishPanelComponent } from '../agent-job/job-publish-panel.component';
import { apiErrorMessage } from '../../core/api-error';
import { LocalProvidersBannerComponent } from '../settings/local-providers-banner.component';
import { WorkflowChatCardComponent } from '../command-chat/cards/workflow-chat-card.component';
import { AlertChatCardComponent } from '../command-chat/cards/alert-chat-card.component';
import { RunChatCardComponent } from '../command-chat/cards/run-chat-card.component';
import { InputRequestChatCardComponent } from '../command-chat/cards/input-request-chat-card.component';

export type { ChatTargetOption } from '../../core/connected-models.service';

/** Подсказки быстрых команд пустого пульта (ключи i18n). */
const CONSOLE_HINTS: readonly string[] = [
  'CONSOLE.HINT_STATUS',
  'CONSOLE.HINT_SHOW_WORKFLOW',
  'CONSOLE.HINT_ALERTS',
  'CONSOLE.HINT_DRAFT',
];

let composerSeq = 0;

/** Панель Чата проекта: выбор модели/CLI-агента, Общение/Создание файлов, лента и draftPrompt (§14.8). */
@Component({
  selector: 'els-chat-panel',
  imports: [
    FormsModule,
    MatSelectModule,
    TranslatePipe,
    VoiceButtonComponent,
    JobPublishPanelComponent,
    LocalProvidersBannerComponent,
    WorkflowChatCardComponent,
    AlertChatCardComponent,
    RunChatCardComponent,
    InputRequestChatCardComponent,
  ],
  // FILE_WRITE: задача CHAT_FILE_WRITE треда — гейты, дифф и публикация прямо в чате (§3.7).
  providers: [AgentJobSession],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex h-full flex-col bg-[var(--el-bg-surface)] text-[var(--el-text)]">
      @if (!isPhone() || targetOptions().length === 0) {
        <els-local-providers-banner class="px-3 pt-2" (connected)="loadTargets()" />
      }
      <div
        class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--el-border)] px-3 py-2.5"
      >
        <div class="flex items-center gap-2 min-w-0 flex-1" [class.flex-wrap]="!isPhone()">
          <label for="chat-target-select" class="visually-hidden">
            {{ 'CHAT.TARGET_LABEL' | translate }}
          </label>
          <select
            id="chat-target-select"
            [value]="selectedTargetKey()"
            (change)="onTargetSelectChange($event)"
            data-testid="chat-target-select"
            [class.max-w-56]="!isPhone()"
            [class.min-w-0]="isPhone()"
            [class.flex-1]="isPhone()"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--el-text)]"
          >
            @for (opt of targetOptions(); track opt.key) {
              <option [value]="opt.key">{{ opt.label }}</option>
            } @empty {
              <option value="">{{ 'CHAT.NO_TARGETS' | translate }}</option>
            }
          </select>

          <div
            role="group"
            [attr.aria-label]="'CHAT.MODE_GROUP_LABEL' | translate"
            class="inline-flex rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-0.5"
          >
            <button
              type="button"
              data-mode="CHAT_ONLY"
              class="rounded-[calc(var(--el-radius)-2px)] px-2.5 py-1 text-xs font-medium"
              [class.bg-[var(--el-accent)]]="mode() === 'CHAT_ONLY'"
              [class.text-white]="mode() === 'CHAT_ONLY'"
              [attr.aria-pressed]="mode() === 'CHAT_ONLY'"
              (click)="setMode('CHAT_ONLY')"
            >
              {{ 'CHAT.MODE_CHAT_ONLY' | translate }}
            </button>
            <button
              type="button"
              data-mode="FILE_WRITE"
              data-testid="chat-mode-file-write"
              class="rounded-[calc(var(--el-radius)-2px)] px-2.5 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45"
              [class.bg-[var(--el-accent)]]="mode() === 'FILE_WRITE'"
              [class.text-white]="mode() === 'FILE_WRITE'"
              [disabled]="isProviderTarget()"
              [attr.aria-pressed]="mode() === 'FILE_WRITE'"
              [title]="isProviderTarget() ? ('CHAT.MODE_FILE_WRITE_HINT' | translate) : ''"
              (click)="setMode('FILE_WRITE')"
            >
              {{ 'CHAT.MODE_FILE_WRITE' | translate }}
            </button>
          </div>
        </div>

        @if (closable()) {
          <button
            type="button"
            class="rounded px-2 py-1 text-xs text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
            [attr.aria-label]="'TOPBAR.CLOSE_CHAT_DRAWER' | translate"
            (click)="closed.emit()"
          >
            ✕
          </button>
        }
      </div>

      @if (isProviderTarget() && !isPhone()) {
        <p
          class="border-b border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-3 py-1 text-[11px] text-[var(--el-text-muted)]"
        >
          {{ 'CHAT.MODE_FILE_WRITE_HINT' | translate }}
        </p>
      }

      <div
        #feed
        class="flex-1 overflow-y-auto px-3 py-3"
        data-testid="chat-feed"
        (scroll)="onFeedScroll()"
      >
        <ul
          class="flex flex-col gap-3"
          [class.mx-auto]="isConsole()"
          [class.max-w-3xl]="isConsole()"
          role="list"
        >
          @for (msg of messages(); track msg.id) {
            <li
              class="rounded-[var(--el-radius)] border p-3 text-xs"
              [class.rounded-2xl]="isPhone()"
              [class.ml-10]="isPhone() && msg.role === 'user'"
              [class.mr-6]="isPhone() && msg.role !== 'user'"
              [class.border-[var(--el-accent)]]="msg.role === 'user'"
              [class.bg-[rgba(47,129,247,0.1)]]="msg.role === 'user'"
              [class.border-[var(--el-border)]]="msg.role !== 'user' && msg.status !== 'FAILED'"
              [class.border-[var(--el-danger)]]="msg.status === 'FAILED'"
              [class.bg-[var(--el-bg-canvas)]]="msg.role !== 'user'"
              [attr.data-status]="msg.status ?? 'COMPLETED'"
              data-testid="chat-message"
            >
              <div
                class="mb-1 flex items-center justify-between text-[11px] text-[var(--el-text-muted)]"
              >
                <span class="flex items-center gap-1.5">
                  @if (!isPhone()) {
                    <span class="font-semibold uppercase">{{ msg.role }}</span>
                  }
                  @if (msg.modelUsed) {
                    <span
                      class="rounded-full border border-[var(--el-border)] px-1.5 font-mono text-[10px] normal-case"
                      data-testid="msg-model-used"
                      >{{ msg.modelUsed }}</span
                    >
                  }
                </span>
                @if (msg.tokenUsageId) {
                  <span class="font-mono">{{
                    'CHAT.TOKEN_USAGE' | translate: { id: msg.tokenUsageId.slice(0, 8) }
                  }}</span>
                }
              </div>

              @if (msg.status === 'QUEUED') {
                <!-- V3-18: ответ печатается потоком (chat.stream.delta, только RAM) -->
                <p
                  class="whitespace-pre-wrap text-[var(--el-text)] after:ml-0.5 after:animate-pulse after:text-[var(--el-accent)] after:content-['▍']"
                  data-testid="chat-streaming"
                  aria-live="polite"
                  [textContent]="streamText(msg.id)"
                ></p>
                @if (!streamText(msg.id)) {
                  <p class="text-[11px] text-[var(--el-text-muted)]">
                    {{ 'CHAT.STREAMING' | translate }}
                  </p>
                }
              } @else if (msg.status === 'FAILED') {
                <p class="text-[11px] font-semibold text-[var(--el-danger)]" role="alert">
                  {{ 'CHAT.REPLY_FAILED' | translate }}
                </p>
                <p class="whitespace-pre-wrap text-[var(--el-text-muted)]">{{ msg.content }}</p>
              } @else {
                <p class="whitespace-pre-wrap text-[var(--el-text)]">{{ msg.content }}</p>
              }

              @for (card of msg.cards ?? []; track $index) {
                <div class="mt-3" data-testid="chat-card" [attr.data-card-type]="card.type">
                  @switch (card.type) {
                    @case ('workflow') {
                      <els-workflow-chat-card
                        [workflowId]="card.workflowId"
                        (showGraph)="openWorkflowGraph.emit($event)"
                      />
                    }
                    @case ('alert') {
                      <els-alert-chat-card [alertId]="card.alertId" />
                    }
                    @case ('run') {
                      <els-run-chat-card
                        [workflowRunId]="card.workflowRunId"
                        (showGraph)="openWorkflowGraph.emit($event)"
                      />
                    }
                    @case ('input_request') {
                      <els-input-request-chat-card [requestId]="card.requestId" />
                    }
                    @case ('screen') {
                      <button
                        type="button"
                        class="flex w-full items-center justify-between gap-2 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-left text-xs hover:border-[var(--el-accent)]"
                        data-testid="chat-card-screen"
                        (click)="openScreen.emit(card.screen)"
                      >
                        <span>{{ screenCardLabel(card.screen) }}</span>
                        <span aria-hidden="true" class="text-[var(--el-text-muted)]">›</span>
                      </button>
                    }
                  }
                </div>
              }

              @if (msg.draftPrompt; as draft) {
                <div
                  class="mt-3 rounded-[var(--el-radius)] border border-[var(--el-accent)] bg-[var(--el-bg-surface)] p-3"
                  data-testid="draft-prompt-card"
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[11px] font-semibold text-[var(--el-accent)]">
                      {{ 'CHAT.DRAFT_PROMPT.BADGE' | translate }}
                    </span>
                    <span
                      class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px] text-[var(--el-text-muted)]"
                    >
                      {{
                        (draft.goal === 'WORKFLOW' || draft.goal === 'ROUTINE'
                          ? 'CHAT.DRAFT_PROMPT.GOAL_WORKFLOW'
                          : 'CHAT.DRAFT_PROMPT.GOAL_NODE'
                        ) | translate
                      }}
                    </span>
                  </div>
                  <div class="mt-1 text-xs font-semibold text-[var(--el-text)]">
                    {{ draft.title }}
                  </div>
                  <p class="mt-1 whitespace-pre-wrap text-xs text-[var(--el-text-muted)]">
                    {{ draft.text }}
                  </p>
                  <div class="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid="draft-prompt-test-workflow"
                      class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1.5 text-xs font-medium text-white hover:brightness-110"
                      (click)="testDraftAsWorkflow(draft)"
                    >
                      {{ 'CHAT.DRAFT_PROMPT.TEST_WORKFLOW' | translate }}
                    </button>
                    <button
                      type="button"
                      data-testid="draft-prompt-create-node"
                      class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--el-text)] hover:border-[var(--el-accent)]"
                      (click)="createNodeFromDraft(draft)"
                    >
                      {{ 'CHAT.DRAFT_PROMPT.CREATE_NODE' | translate }}
                    </button>
                  </div>
                </div>
              }

              @if (msg.fileDiff; as diff) {
                <div
                  class="mt-3 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2.5"
                >
                  <div class="text-[11px] font-semibold">
                    {{ 'CHAT.FILE_DIFF_TITLE' | translate: { branch: diff.branch } }}
                  </div>
                  <ul class="mt-1.5 flex flex-col gap-1 font-mono text-[11px]">
                    @for (file of diff.files; track file.path) {
                      <li class="flex items-center justify-between gap-2">
                        <span class="truncate">{{ file.path }}</span>
                        <span class="shrink-0 text-[var(--el-text-muted)]">
                          +{{ file.additions }} / -{{ file.deletions }}
                          @if (file.outsideAllowlist) {
                            <span class="ml-1 text-[var(--el-demo)]">
                              {{ 'CHAT.FILE_DIFF_OUTSIDE_ALLOWLIST' | translate }}
                            </span>
                          }
                        </span>
                      </li>
                    }
                  </ul>
                  @if (diff.patch) {
                    <details class="mt-1.5">
                      <summary class="cursor-pointer text-[11px] text-[var(--el-accent)]">
                        {{ 'CHAT.FILE_DIFF_PATCH' | translate }}
                      </summary>
                      <pre
                        class="mt-1 max-h-64 overflow-auto font-mono text-[10px]"
                        data-testid="chat-file-patch"
                        >{{ diff.patch }}</pre>
                    </details>
                  }
                  @if (msg.id === lastDiffMessageId() && jobSession.job()?.id === diff.jobId) {
                    <div class="mt-2 border-t border-[var(--el-border)] pt-2">
                      <els-job-publish-panel />
                    </div>
                  }
                </div>
              }
            </li>
          } @empty {
            @if (!pendingUserText()) {
              @if (isConsole()) {
                <li
                  class="flex flex-col items-center gap-3 py-10 text-center"
                  data-testid="console-welcome"
                >
                  <div class="text-2xl" aria-hidden="true">💬</div>
                  <h2 class="text-sm font-semibold text-[var(--el-text)]">
                    {{ 'CONSOLE.WELCOME_TITLE' | translate }}
                  </h2>
                  <p class="max-w-md text-xs text-[var(--el-text-muted)]">
                    {{ 'CONSOLE.WELCOME_TEXT' | translate }}
                  </p>
                  <div class="flex flex-wrap justify-center gap-2">
                    @for (hint of hints(); track hint) {
                      <button
                        type="button"
                        class="rounded-full border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-3 py-1 text-xs text-[var(--el-text)] hover:border-[var(--el-accent)]"
                        data-testid="console-hint"
                        (click)="useHint(hint)"
                      >
                        {{ hint | translate }}
                      </button>
                    }
                  </div>
                </li>
              } @else {
                <li class="py-6 text-center text-xs text-[var(--el-text-muted)]">
                  {{ 'CHAT.EMPTY_MESSAGES' | translate }}
                </li>
              }
            }
          }
          @if (pendingUserText(); as pending) {
            <li
              class="rounded-[var(--el-radius)] border border-[var(--el-accent)] bg-[rgba(47,129,247,0.1)] p-3 text-xs opacity-80"
              data-testid="chat-pending-user"
            >
              <div
                class="mb-1 flex items-center justify-between text-[11px] text-[var(--el-text-muted)]"
              >
                <span class="font-semibold uppercase">user</span>
                <span>{{ 'COMMON.LOADING' | translate }}</span>
              </div>
              <p class="whitespace-pre-wrap text-[var(--el-text)]">{{ pending }}</p>
            </li>
          }
        </ul>
      </div>

      @if (errorText(); as errorMsg) {
        <p
          class="border-t border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-3 py-1.5 text-xs text-[var(--el-danger)]"
          role="alert"
          data-testid="chat-error"
        >
          {{ errorMsg }}
        </p>
      }

      <form class="border-t border-[var(--el-border)] p-3" (ngSubmit)="submitMessage()">
        <label [for]="composerId" class="visually-hidden">
          {{ 'CHAT.COMPOSER_LABEL' | translate }}
        </label>
        <div
          class="flex items-end gap-2"
          [class.mx-auto]="isConsole()"
          [class.max-w-3xl]="isConsole()"
        >
          <textarea
            #composerRef
            [id]="composerId"
            data-testid="chat-composer"
            name="messageText"
            rows="2"
            [value]="draftText()"
            (input)="onComposerInput($event)"
            (compositionend)="onCompositionEnd($event)"
            (keydown)="onComposerKeydown($event)"
            [placeholder]="'CHAT.COMPOSER_PLACEHOLDER' | translate"
            class="min-h-10 flex-1 resize-y rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-3 py-2 text-xs text-[var(--el-text)]"
          ></textarea>
          @if (isConsole() && !isPhone()) {
            <button
              type="button"
              disabled
              class="min-h-9 rounded-[var(--el-radius)] border border-[var(--el-border)] px-2 text-sm opacity-50"
              [attr.aria-label]="'CONSOLE.ATTACH_SOON' | translate"
              [title]="'CONSOLE.ATTACH_SOON' | translate"
              data-testid="composer-attach"
            >
              📎
            </button>
          }
          <els-voice-button
            [targetInput]="composerRef"
            (transcribed)="onVoiceTranscribed(composerRef.value)"
          />
          <button
            type="submit"
            data-testid="chat-send"
            [disabled]="
              sending() ||
              replying() ||
              !draftText().trim() ||
              !selectedTarget() ||
              targetUnavailable()
            "
            class="min-h-9 rounded-[var(--el-radius)] bg-[var(--el-accent)] px-3 py-2 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
          >
            {{ 'CHAT.SEND' | translate }}
          </button>
        </div>
      </form>
    </div>
  `,
})
export class ChatPanelComponent {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly store = inject(ShellStoreService);
  private readonly dialogs = inject(DialogsService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly thread = input<ChatThread | null>(null);
  readonly closable = input(false);
  /**
   * `console` — пульт на всю ширину (V3-09); `phone` — чат внутри пульта-«телефона» (V3-11a):
   * пузыри мессенджера, приветствие с подсказками раздела, вложения.
   */
  readonly variant = input<'drawer' | 'console' | 'phone'>('drawer');
  /** V3-11a: где пользователь в системе — уходит в тело сообщения (`context`). */
  readonly consoleContext = input<ConsoleContext | null>(null);
  /** Подсказки пустого диалога (ключи i18n); по умолчанию — общие подсказки пульта. */
  readonly hintKeys = input<readonly string[] | null>(null);
  /**
   * Сценарий контекста для нового треда (`routineId` строгого V2-тела до V3-18).
   * `undefined` — как в выдвижном чате: активный сценарий холста; `null` — без сценария.
   */
  readonly contextWorkflowId = input<string | null | undefined>(undefined);
  readonly closed = output();
  readonly threadUpdated = output<ChatThread>();
  readonly threadCreated = output<ChatThread>();
  /** Карточка сценария просит выдвижной граф (V3-10). */
  readonly openWorkflowGraph = output<string>();
  /** Карточка `screen` (V3-11a): ассистент предлагает экран пульта. */
  readonly openScreen = output<ConsoleScreen>();

  private readonly models = inject(ConnectedModelsService);
  /** Цель треда, которой нет среди подключённых моделей (V3-11a). */
  private readonly unavailableTarget = signal<ChatTargetOption | null>(null);
  readonly targetOptions = computed<ChatTargetOption[]>(() => {
    const missing = this.unavailableTarget();
    return missing ? [...this.models.options(), missing] : this.models.options();
  });
  readonly targetUnavailable = computed(
    () => this.unavailableTarget()?.key === this.selectedTargetKey(),
  );
  readonly selectedTarget = signal<ChatTarget | null>(null);
  readonly mode = signal<ChatMode>('CHAT_ONLY');
  readonly messages = signal<ChatMessage[]>([]);
  readonly draftText = signal('');
  readonly sending = signal(false);
  readonly pendingUserText = signal<string | null>(null);
  readonly errorText = signal<string | null>(null);
  /** V3-18: накопленный текст потоковых ответов (`chat.stream.delta`) по id реплики — только RAM. */
  readonly streams = signal<Record<string, { seq: number; text: string }>>({});
  /** В треде есть ответ в работе (`QUEUED`): сервер принимает один ответ на тред за раз. */
  readonly replying = computed(() => this.messages().some((m) => m.status === 'QUEUED'));
  private readonly feed = viewChild<ElementRef<HTMLElement>>('feed');
  /** Лента «прилипает» к низу, пока пользователь не прокрутил вверх. */
  private stickToBottom = true;

  private inputMode: 'text' | 'voice' = 'text';
  private lastCompositionEndAt: number | null = null;

  readonly selectedTargetKey = computed(() => {
    const t = this.selectedTarget();
    return t ? serializeChatTarget(t) : '';
  });

  readonly isProviderTarget = computed(() => this.selectedTarget()?.type === 'provider');
  readonly isConsole = computed(() => this.variant() !== 'drawer');
  readonly isPhone = computed(() => this.variant() === 'phone');
  readonly selectedTargetLabel = computed(
    () => this.targetOptions().find((o) => o.key === this.selectedTargetKey())?.label ?? null,
  );
  readonly composerId = `chat-composer-input-${++composerSeq}`;
  readonly hints = computed(() => this.hintKeys() ?? CONSOLE_HINTS);

  readonly jobSession = inject(AgentJobSession);
  /** Кнопки публикации — только у последнего диффа треда. */
  readonly lastDiffMessageId = computed(
    () => [...this.messages()].reverse().find((m) => m.fileDiff !== undefined)?.id ?? null,
  );

  constructor() {
    void this.models.ensureLoaded().then(() => {
      this.pickDefaultTarget();
      const current = this.selectedTarget();
      if (current) this.ensureOptionExists(current);
    });

    // Индикатор активной модели в строке статуса (§16.2).
    effect(() => {
      const label = this.selectedTargetLabel();
      if (label) this.store.activeModelLabel.set(label);
    });

    effect((onCleanup) => {
      const currentThread = this.thread();
      if (!currentThread) {
        this.messages.set([]);
        this.mode.set('CHAT_ONLY');
        return;
      }

      this.mode.set(currentThread.mode);
      if (currentThread.worktreeJobId) void this.jobSession.open(currentThread.worktreeJobId);
      this.selectedTarget.set(currentThread.target);
      this.ensureOptionExists(currentThread.target);
      void this.loadMessages(currentThread.id);

      const release = this.realtime.joinRoom(`chat:${currentThread.id}` as RealtimeRoom);
      onCleanup(() => release());
    });

    this.realtime
      .on('chat.message')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((message) => {
        if (this.thread()?.id === message.threadId) {
          this.upsertMessage(message);
        }
      });

    // Новые реплики и печатающийся ответ видны без ручной прокрутки.
    afterRenderEffect(() => {
      this.messages();
      this.streams();
      const el = this.feed()?.nativeElement;
      if (el && this.stickToBottom) el.scrollTop = el.scrollHeight;
    });

    // Дельта может прийти раньше ответа на POST (воркер быстрее HTTP) — копим по id реплики.
    this.realtime
      .on('chat.stream.delta')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ messageId, seq, delta }) => {
        this.streams.update((all) => {
          const prev = all[messageId];
          if (prev && seq <= prev.seq) return all;
          return { ...all, [messageId]: { seq, text: (prev?.text ?? '') + delta } };
        });
      });
  }

  onFeedScroll(): void {
    const el = this.feed()?.nativeElement;
    if (el) this.stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }

  streamText(messageId: string): string {
    return this.streams()[messageId]?.text ?? '';
  }

  /** Перечитать реально подключённые модели (после подключения провайдера из баннера). */
  async loadTargets(): Promise<void> {
    await this.models.refresh();
    this.pickDefaultTarget();
  }

  private pickDefaultTarget(): void {
    if (this.selectedTarget()) return;
    const first = this.models.options()[0];
    if (first) this.selectedTarget.set(first.target);
  }

  async setMode(next: ChatMode): Promise<void> {
    if (next === 'FILE_WRITE' && this.isProviderTarget()) {
      return;
    }
    this.mode.set(next);
    const active = this.thread();
    if (active && active.mode !== next) {
      try {
        const updated = await this.api.updateChatThread(active.id, { mode: next });
        this.threadUpdated.emit(updated);
      } catch (error) {
        this.mode.set(active.mode);
        this.store.notify(
          apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
          'error',
        );
      }
    }
  }

  async onTargetSelectChange(event: Event): Promise<void> {
    const key = (event.target as HTMLSelectElement | null)?.value ?? '';
    const option = this.targetOptions().find((o) => o.key === key);
    if (!option) return;

    const nextTarget = option.target;
    const nextMode: ChatMode = nextTarget.type === 'provider' ? 'CHAT_ONLY' : this.mode();
    this.selectedTarget.set(nextTarget);
    this.mode.set(nextMode);

    const active = this.thread();
    if (active) {
      try {
        const updated = await this.api.updateChatThread(active.id, {
          target: nextTarget,
          mode: nextMode,
        });
        this.threadUpdated.emit(updated);
      } catch (error) {
        this.store.notify(
          apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
          'error',
        );
      }
    }
  }

  onComposerInput(event: Event): void {
    this.inputMode = 'text';
    this.draftText.set((event.target as HTMLTextAreaElement | null)?.value ?? '');
  }

  onVoiceTranscribed(value: string): void {
    this.inputMode = 'voice';
    this.draftText.set(value);
  }

  onCompositionEnd(event: CompositionEvent): void {
    // Защита от инверсии порядка событий в Safari (WebKit bug 165004).
    this.lastCompositionEndAt = event.timeStamp;
  }

  onComposerKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    if (event.isComposing) return;
    if (
      this.lastCompositionEndAt !== null &&
      Math.abs(event.timeStamp - this.lastCompositionEndAt) < 50
    ) {
      return;
    }
    void this.submitMessage();
  }

  async submitMessage(): Promise<void> {
    const text = this.draftText().trim();
    const target = this.selectedTarget();
    if (!text || !target || this.sending() || this.targetUnavailable()) return;

    this.sending.set(true);
    this.errorText.set(null);
    this.pendingUserText.set(text);
    this.draftText.set('');
    try {
      let currentThread = this.thread();
      if (!currentThread) {
        const ctxWorkflowId = this.contextWorkflowId();
        const routineId =
          ctxWorkflowId === undefined ? this.store.activeWorkflowId() : ctxWorkflowId;
        currentThread = await this.api.createChatThread({
          mode: this.mode(),
          target,
          ...(routineId ? { routineId } : {}),
        });
        this.threadCreated.emit(currentThread);
      }

      const context = this.consoleContext();
      const response = await this.api.postChatMessage(currentThread.id, {
        text,
        inputMode: this.inputMode,
        ...(context && { context }),
      });
      this.pendingUserText.set(null);
      this.upsertMessage(response.message);
      // V3-18: CHAT_ONLY возвращает реплику `QUEUED` — текст допечатает поток, итог придёт `chat.message`.
      if (response.reply) {
        this.upsertMessage(response.reply);
      }
      // FILE_WRITE: сообщение поставило задачу CHAT_FILE_WRITE — подписываемся на её ленту и публикацию.
      if (response.jobId) void this.jobSession.open(response.jobId);
      this.inputMode = 'text';
    } catch (error) {
      this.pendingUserText.set(null);
      this.draftText.set(text);
      const msg = apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC'));
      this.errorText.set(msg);
      this.store.notify(msg, 'error');
    } finally {
      this.sending.set(false);
    }
  }

  screenCardLabel(screen: ConsoleScreen): string {
    if (screen.kind === 'settings') {
      return this.translate.instant('PHONE.OPEN_SETTINGS', {
        section: this.translate.instant('SETTINGS.TAB.' + screen.section),
      });
    }
    if (screen.kind === 'node') return this.translate.instant('PHONE.OPEN_NODE');
    if (screen.kind === 'data') return screen.title;
    return this.translate.instant('PHONE.TAB_CHAT');
  }

  useHint(key: string): void {
    this.inputMode = 'text';
    this.draftText.set(this.translate.instant(key));
  }

  testDraftAsWorkflow(draft: DraftPrompt): void {
    this.dialogs.openCreateWorkflow({
      title: draft.title,
      promptText: draft.text,
      folderId: draft.folderId,
      executionMode: draft.executionMode,
    });
  }

  createNodeFromDraft(draft: DraftPrompt): void {
    this.dialogs.openAddNode({
      kind:
        draft.nodeKind ??
        (draft.elementKind ? nodeKindFromElementKind(draft.elementKind) : undefined),
      promptText: draft.text,
    });
  }

  private async loadMessages(threadId: string): Promise<void> {
    try {
      const list = await this.api.listChatMessages(threadId);
      if (this.thread()?.id === threadId) {
        // Ответ, пришедший раньше ленты (новый тред), не теряем: сливаем по id.
        this.messages.update((prev) => [
          ...list,
          ...prev.filter((m) => m.threadId === threadId && !list.some((l) => l.id === m.id)),
        ]);
      }
    } catch (error) {
      this.errorText.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    }
  }

  /**
   * Вставить или обновить реплику по id. Итог (`COMPLETED | FAILED`) не откатывается к `QUEUED`,
   * если ответ на POST пришёл позже финального `chat.message`.
   */
  private upsertMessage(msg: ChatMessage): void {
    this.messages.update((prev) => {
      const index = prev.findIndex((existing) => existing.id === msg.id);
      if (index < 0) return [...prev, msg];
      const existing = prev[index];
      if (existing?.status !== 'QUEUED' && msg.status === 'QUEUED') return prev;
      const next = [...prev];
      next[index] = msg;
      return next;
    });
    if (msg.status !== 'QUEUED') {
      this.streams.update((all) =>
        msg.id in all
          ? Object.fromEntries(Object.entries(all).filter(([id]) => id !== msg.id))
          : all,
      );
    }
  }

  /**
   * Цель треда больше не подключена (провайдер выключен/модель выгружена): показываем её с
   * пометкой «недоступна», а не как рабочую модель — отправка запрещена до выбора другой.
   */
  private ensureOptionExists(target: ChatTarget): void {
    const key = serializeChatTarget(target);
    if (this.models.options().some((opt) => opt.key === key)) {
      this.unavailableTarget.set(null);
      return;
    }
    const name =
      target.type === 'provider'
        ? target.modelId
        : this.translate.instant('CHAT.TARGET_CLI_DEFAULT', { agent: target.agent });
    this.unavailableTarget.set({
      key,
      label: this.translate.instant('CHAT.TARGET_UNAVAILABLE', { name }),
      target,
    });
  }
}
