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
import { Router } from '@angular/router';
import {
  ChatReplyLengthSchema,
  nodeKindFromElementKind,
  type ChatMessage,
  type ChatReplyLength,
  type ChatTarget,
  type ChatThread,
  type ChatToolCall,
  type ChatWorkSession,
  type ConsoleContext,
  type ConsoleScreen,
  type CreateAgentInstructionRequestV3,
  type DraftPrompt,
  type RealtimeRoom,
} from '@elsync/shared';
import { canRoleUseChatWork, estimateTokens } from '@elsync/shared/console-core';
import { orchestratorForChatTarget } from '@elsync/shared/orchestrator';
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
import { apiErrorMessage } from '../../core/api-error';
import { LocalProvidersBannerComponent } from '../settings/local-providers-banner.component';
import { WorkflowChatCardComponent } from '../command-chat/cards/workflow-chat-card.component';
import { AlertChatCardComponent } from '../command-chat/cards/alert-chat-card.component';
import { RunChatCardComponent } from '../command-chat/cards/run-chat-card.component';
import { InputRequestChatCardComponent } from '../command-chat/cards/input-request-chat-card.component';
import { AgentInstructionChatCardComponent } from '../command-chat/cards/agent-instruction-chat-card.component';
import { SubagentChipsComponent } from '../../shared/subagent-chips/subagent-chips.component';
import { ChatComposerComponent, type ComposerSubmit } from './chat-composer.component';
import { WorkSessionBarComponent } from './work-session-bar.component';

export type { ChatTargetOption } from '../../core/connected-models.service';

const REPLY_LENGTH_STORAGE_KEY = 'elsync.chat.replyLength';

/** Последняя выбранная длина ответа; при недоступном localStorage — `normal`. */
function loadReplyLength(): ChatReplyLength {
  try {
    const parsed = ChatReplyLengthSchema.safeParse(
      globalThis.localStorage?.getItem(REPLY_LENGTH_STORAGE_KEY),
    );
    return parsed.success ? parsed.data : 'normal';
  } catch {
    // Приватный режим / запрет хранилища: настройка просто не сохраняется между сессиями.
    return 'normal';
  }
}

/** Подсказки быстрых команд пустого пульта (ключи i18n). */
const CONSOLE_HINTS: readonly string[] = [
  'CONSOLE.HINT_STATUS',
  'CONSOLE.HINT_SHOW_WORKFLOW',
  'CONSOLE.HINT_ALERTS',
  'CONSOLE.HINT_DRAFT',
];

/**
 * Панель Чата проекта (§14.8, V3-11b): один Read-Only режим, лента с карточками и draftPrompt,
 * композер в стиле Gemini / Claude (вложения, выбор модели, индикатор контекста, голос, отправка).
 */
@Component({
  selector: 'els-chat-panel',
  imports: [
    TranslatePipe,
    ChatComposerComponent,
    LocalProvidersBannerComponent,
    WorkflowChatCardComponent,
    AlertChatCardComponent,
    RunChatCardComponent,
    InputRequestChatCardComponent,
    AgentInstructionChatCardComponent,
    SubagentChipsComponent,
    WorkSessionBarComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex h-full flex-col bg-[var(--el-bg-surface)] text-[var(--el-text)]">
      @if (!isPhone() || targetOptions().length === 0) {
        <els-local-providers-banner class="px-3 pt-2" (connected)="loadTargets()" />
      }
      @if (closable()) {
        <div class="flex justify-end border-b border-[var(--el-border)] px-3 py-1.5">
          <button
            type="button"
            class="rounded px-2 py-1 text-xs text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
            [attr.aria-label]="'TOPBAR.CLOSE_CHAT_DRAWER' | translate"
            (click)="closed.emit()"
          >
            ✕
          </button>
        </div>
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
                  class="whitespace-pre-wrap text-base leading-relaxed text-[var(--el-text)] after:ml-0.5 after:animate-pulse after:text-[var(--el-accent)] after:content-['▍']"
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
                <p
                  class="whitespace-pre-wrap text-base leading-relaxed text-[var(--el-text-muted)]"
                >
                  {{ msg.content }}
                </p>
              } @else {
                <p class="whitespace-pre-wrap text-base leading-relaxed text-[var(--el-text)]">
                  {{ msg.content }}
                </p>
              }

              @if (toolCallsFor(msg).length > 0) {
                <els-subagent-chips class="mt-2 block" [runs]="toolCallsFor(msg)" />
              }

              @if (msg.attachments?.length) {
                <ul class="mt-2 flex flex-wrap gap-1.5" role="list">
                  @for (doc of msg.attachments ?? []; track doc.name) {
                    <li
                      class="inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--el-text-muted)]"
                      data-testid="msg-attachment"
                    >
                      <span aria-hidden="true">📄</span><span class="truncate">{{ doc.name }}</span>
                    </li>
                  }
                </ul>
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
                    @case ('agent_instruction') {
                      <els-agent-instruction-chat-card [instructionId]="card.instructionId" />
                    }
                    @case ('work_prompt') {
                      <div
                        class="rounded-[var(--el-radius)] border border-[var(--el-danger)]/60 bg-[var(--el-bg-surface)] p-3 text-xs"
                        data-testid="chat-card-work-prompt"
                      >
                        <div class="flex flex-wrap items-center justify-between gap-2">
                          <span class="text-[11px] font-semibold text-[var(--el-danger)]">
                            {{ 'CHAT.WORK_PROMPT.BADGE' | translate }}
                          </span>
                          <button
                            type="button"
                            class="text-[11px] text-[var(--el-accent)] hover:underline"
                            data-testid="work-prompt-toggle-edit"
                            (click)="togglePromptEditor(msg.id, card.prompt)"
                          >
                            {{
                              (editingPromptId() === msg.id
                                ? 'CHAT.WORK_PROMPT.HIDE_PROMPT'
                                : 'CHAT.WORK_PROMPT.EDIT_PROMPT'
                              ) | translate
                            }}
                          </button>
                        </div>
                        <div class="mt-1 font-semibold text-[var(--el-text)]">
                          {{ card.title }}
                        </div>
                        <ol class="mt-1.5 list-decimal space-y-1 pl-4 text-[var(--el-text-muted)]">
                          @for (task of card.tasks; track $index) {
                            <li data-testid="work-prompt-task">{{ task }}</li>
                          }
                        </ol>
                        @if (editingPromptId() === msg.id) {
                          <textarea
                            rows="4"
                            data-testid="work-prompt-editor"
                            class="mt-2 w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2 font-mono text-[11px] text-[var(--el-text)] outline-none focus:border-[var(--el-accent)]"
                            [value]="promptTextFor(msg.id, card.prompt)"
                            (input)="onPromptEdit(msg.id, $event)"
                          ></textarea>
                        }
                        @if (canExecuteInWork()) {
                          <div class="mt-3 flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              data-testid="work-prompt-execute"
                              class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-3 py-1.5 text-xs font-medium text-white hover:brightness-110 disabled:opacity-50"
                              [disabled]="handingOffId() !== null || !handoffTargetLabel()"
                              [attr.title]="handoffHint()"
                              [attr.data-orchestrator]="handoffTargetLabel() || null"
                              (click)="
                                handOffToOrchestrator(promptTextFor(msg.id, card.prompt), msg.id)
                              "
                            >
                              ⚡
                              {{
                                (handingOffId() === msg.id
                                  ? 'INSTRUCTION_CARD.SENDING'
                                  : 'CHAT.WORK_PROMPT.EXECUTE'
                                ) | translate
                              }}
                              {{ handoffTargetLabel() && '· ' + handoffTargetLabel() }}
                            </button>
                          </div>
                        }
                      </div>
                    }
                    @case ('work_change') {
                      <div
                        class="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-1.5 text-[11px] text-[var(--el-text-muted)]"
                        data-testid="chat-card-work-change"
                      >
                        <span class="text-[var(--el-danger)]" aria-hidden="true">⎇</span>
                        <span class="font-mono text-[var(--el-text)]">{{ card.branch }}</span>
                        <span>{{
                          'CHAT.WORK.FILES' | translate: { count: card.filesChanged }
                        }}</span>
                        <span class="text-[var(--el-success)]">+{{ card.additions }}</span>
                        <span class="text-[var(--el-danger)]">−{{ card.deletions }}</span>
                      </div>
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
                    @if (canExecuteInWork()) {
                      <button
                        type="button"
                        data-testid="draft-send-to-orchestrator"
                        class="rounded-[var(--el-radius)] border border-[var(--el-accent)] bg-[var(--el-bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--el-accent)] hover:bg-[rgba(47,129,247,0.12)] disabled:opacity-50"
                        [disabled]="handingOffId() !== null || !handoffTargetLabel()"
                        [attr.title]="handoffHint()"
                        [attr.data-orchestrator]="handoffTargetLabel() || null"
                        (click)="handOffToOrchestrator(draft.text, msg.id)"
                      >
                        ⚡
                        {{
                          (handingOffId() === msg.id
                            ? 'INSTRUCTION_CARD.SENDING'
                            : 'INSTRUCTION_CARD.SEND_TO_ORCHESTRATOR'
                          ) | translate
                        }}
                        {{ handoffTargetLabel() && '· ' + handoffTargetLabel() }}
                      </button>
                    }
                  </div>
                </div>
              } @else if (canHandOffMessage(msg)) {
                <div class="mt-2 flex justify-end">
                  <button
                    type="button"
                    data-testid="msg-send-to-orchestrator"
                    class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--el-text)] hover:border-[var(--el-accent)] disabled:opacity-50"
                    [disabled]="handingOffId() !== null || !handoffTargetLabel()"
                    [attr.title]="handoffHint()"
                    [attr.data-orchestrator]="handoffTargetLabel() || null"
                    (click)="handOffToOrchestrator(msg.content, msg.id)"
                  >
                    ⚡
                    {{
                      (handingOffId() === msg.id
                        ? 'INSTRUCTION_CARD.SENDING'
                        : 'INSTRUCTION_CARD.SEND_TO_ORCHESTRATOR'
                      ) | translate
                    }}
                    {{ handoffTargetLabel() && '· ' + handoffTargetLabel() }}
                  </button>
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
              <p class="whitespace-pre-wrap text-base leading-relaxed text-[var(--el-text)]">
                {{ pending }}
              </p>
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

      <div
        class="px-3 pb-3 pt-2"
        [class.mx-auto]="isConsole()"
        [class.w-full]="isConsole()"
        [class.max-w-3xl]="isConsole() && !isPhone()"
      >
        @if (workSession(); as ws) {
          <els-work-session-bar [session]="ws" (closed)="onWorkClosed()" />
        }
        <els-chat-composer
          #composer
          [(text)]="draftText"
          [(replyLength)]="replyLength"
          [options]="targetOptions()"
          [selectedKey]="selectedTargetKey()"
          [targetUnavailable]="targetUnavailable()"
          [busy]="sending() || replying()"
          [usedTokens]="usedTokens()"
          [accessMode]="workMode() ? 'work' : 'read'"
          [workAllowed]="workAllowed()"
          (command)="sendCommand($event)"
          (send)="submitMessage($event)"
          (selectTarget)="onTargetSelected($event.target)"
          (connectModels)="connectModels()"
          (voiceInput)="inputMode = 'voice'"
        />
      </div>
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
  /** Режим `/work`: CLI-агент правит репозиторий в ветке-worktree треда. */
  readonly workMode = computed(() => this.thread()?.accessMode === 'work');
  /** Открытая ветка треда (`feat/chat-*`): дифф, превью, публикация. */
  readonly workSession = signal<ChatWorkSession | null>(null);
  /** Поколение состояния ветки: ответ GET не перетирает более свежее событие `chat.work.updated`. */
  private workStateSeq = 0;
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
  readonly messages = signal<ChatMessage[]>([]);
  readonly draftText = signal('');
  readonly sending = signal(false);
  /** Длина ответа — выбор пользователя, помнится между сессиями. */
  readonly replyLength = signal<ChatReplyLength>(loadReplyLength());
  readonly pendingUserText = signal<string | null>(null);
  readonly errorText = signal<string | null>(null);
  /** V3-18: накопленный текст потоковых ответов (`chat.stream.delta`) по id реплики — только RAM. */
  readonly streams = signal<Record<string, { seq: number; text: string }>>({});
  /** V3-19: живые вызовы субагентов (`chat.tool_call`) во время печати ответа — только RAM. */
  readonly liveToolCalls = signal<Record<string, ChatToolCall[]>>({});
  readonly handingOffId = signal<string | null>(null);
  readonly editingPromptId = signal<string | null>(null);
  readonly editedPrompts = signal<Record<string, string>>({});
  /** В треде есть ответ в работе (`QUEUED`): сервер принимает один ответ на тред за раз. */
  readonly replying = computed(() => this.messages().some((m) => m.status === 'QUEUED'));
  private readonly feed = viewChild<ElementRef<HTMLElement>>('feed');
  /** Лента «прилипает» к низу, пока пользователь не прокрутил вверх. */
  private stickToBottom = true;

  inputMode: 'text' | 'voice' = 'text';
  private readonly composer = viewChild<ChatComposerComponent>('composer');
  private readonly router = inject(Router);

  readonly selectedTargetKey = computed(() => {
    const t = this.selectedTarget();
    return t ? serializeChatTarget(t) : '';
  });

  readonly isConsole = computed(() => this.variant() !== 'drawer');
  readonly isPhone = computed(() => this.variant() === 'phone');
  /** Выбранной модели и роли пользователя разрешён режим `/work` (Настройки → CLI-агенты + RBAC). */
  readonly workAllowed = computed(
    () =>
      canRoleUseChatWork(this.store.userRole()) &&
      (this.targetOptions().find((o) => o.key === this.selectedTargetKey())?.workAllowed ?? false),
  );
  readonly handoffChoice = computed(() => {
    const target = this.selectedTarget();
    const key = this.selectedTargetKey();
    const option = this.targetOptions().find((o) => o.key === key);
    return orchestratorForChatTarget(target, option?.providerType);
  });
  readonly handoffTargetLabel = computed(() => {
    const choice = this.handoffChoice();
    if (!choice.ok) return '';
    const agent = this.translate.instant(`WIZARD.AGENT_${choice.agent}`);
    return choice.modelId ? `${agent} · ${choice.modelId}` : agent;
  });
  readonly handoffHint = computed(() => {
    const target = this.handoffTargetLabel();
    return target
      ? this.translate.instant('INSTRUCTION_CARD.SEND_TO_HINT', { target })
      : this.translate.instant('INSTRUCTION_CARD.UNSUPPORTED_TARGET');
  });
  /** Кнопки «Отдать на исполнение» доступны строго в режиме WORK у разрешённых моделей/ролей. */
  readonly canExecuteInWork = computed(
    () => this.workMode() && this.workAllowed() && this.handoffChoice().ok,
  );

  readonly selectedTargetLabel = computed(
    () => this.targetOptions().find((o) => o.key === this.selectedTargetKey())?.label ?? null,
  );
  readonly hints = computed(() => this.hintKeys() ?? CONSOLE_HINTS);

  /**
   * V3-11b: занятый контекст — по последнему ответу модели (вход + выход, как считает провайдер);
   * без ответов — грубая оценка по тексту ленты. Черновик и вложения добавляет композер.
   */
  readonly usedTokens = computed(() => {
    const msgs = this.messages();
    const last = [...msgs]
      .reverse()
      .find((m) => m.role === 'assistant' && m.status !== 'QUEUED' && m.inputTokens !== undefined);
    if (last) return (last.inputTokens ?? 0) + (last.outputTokens ?? 0);
    return msgs.reduce((sum, m) => sum + estimateTokens(m.content), 0);
  });

  constructor() {
    effect(() => {
      const value = this.replyLength();
      try {
        globalThis.localStorage?.setItem(REPLY_LENGTH_STORAGE_KEY, value);
      } catch {
        // Хранилище недоступно — выбор действует только в текущей сессии.
      }
    });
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

    // WORK-сессия: перечитывается при смене треда или его ветки (публикация, новая ветка).
    effect(() => {
      const id = this.thread()?.id;
      const jobId = this.thread()?.workJobId;
      if (!id) {
        this.workSession.set(null);
        return;
      }
      void this.loadWorkSession(id, jobId);
    });

    this.realtime
      .on('chat.work.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        if (this.thread()?.id !== state.threadId) return;
        this.workStateSeq++;
        this.workSession.set(state.session);
      });

    effect((onCleanup) => {
      const currentThread = this.thread();
      if (!currentThread) {
        this.messages.set([]);
        return;
      }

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

    this.realtime
      .on('chat.tool_call')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ messageId, ...call }) => {
        this.liveToolCalls.update((all) => ({
          ...all,
          [messageId]: [...(all[messageId] ?? []), call],
        }));
      });
  }

  onFeedScroll(): void {
    const el = this.feed()?.nativeElement;
    if (el) this.stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }

  streamText(messageId: string): string {
    return this.streams()[messageId]?.text ?? '';
  }

  toolCallsFor(msg: ChatMessage): readonly ChatToolCall[] {
    if (msg.toolCalls && msg.toolCalls.length > 0) return msg.toolCalls;
    return this.liveToolCalls()[msg.id] ?? [];
  }

  togglePromptEditor(messageId: string, fallback: string): void {
    if (this.editingPromptId() === messageId) {
      this.editingPromptId.set(null);
      return;
    }
    this.editedPrompts.update((all) =>
      messageId in all ? all : { ...all, [messageId]: fallback },
    );
    this.editingPromptId.set(messageId);
  }

  promptTextFor(messageId: string, fallback: string): string {
    return this.editedPrompts()[messageId] ?? fallback;
  }

  onPromptEdit(messageId: string, event: Event): void {
    const value = (event.target as HTMLTextAreaElement | null)?.value ?? '';
    this.editedPrompts.update((all) => ({ ...all, [messageId]: value }));
  }

  canHandOffMessage(msg: ChatMessage): boolean {
    if (!this.canExecuteInWork()) return false;
    if (msg.role !== 'assistant' || msg.status === 'QUEUED' || msg.status === 'FAILED') {
      return false;
    }
    if (!msg.content.trim()) return false;
    const cards = msg.cards ?? [];
    return !cards.some((c) => c.type === 'agent_instruction' || c.type === 'work_prompt');
  }

  async handOffToOrchestrator(promptText: string, sourceMessageId: string): Promise<void> {
    const trimmed = promptText.trim();
    if (!trimmed || this.handingOffId() !== null || !this.canExecuteInWork()) return;
    this.handingOffId.set(sourceMessageId);
    this.errorText.set(null);
    try {
      const ctx = this.consoleContext();
      const currentThread = this.thread();
      const choice = this.handoffChoice();
      if (!choice.ok) {
        throw new Error(this.translate.instant('INSTRUCTION_CARD.UNSUPPORTED_TARGET'));
      }
      const targetOrchestrator = choice.agent;
      const model = {
        ...(choice.modelId !== undefined && { modelId: choice.modelId }),
        ...(choice.localProviderId !== undefined && { localProviderId: choice.localProviderId }),
      };

      let body: CreateAgentInstructionRequestV3;
      if (ctx?.scopeType === 'NODE' && ctx.nodeId && ctx.workflowId) {
        body = {
          scopeType: 'NODE',
          scopeId: ctx.nodeId,
          workflowId: ctx.workflowId,
          namespace: `workflow:${ctx.workflowId}`,
          promptText: trimmed,
          targetOrchestrator,
          ...model,
          ...(currentThread && { chatSessionId: currentThread.id }),
          sourceMessageId,
          workMode: true,
        };
      } else if (
        (ctx?.scopeType === 'WORKFLOW' && ctx.workflowId) ||
        currentThread?.routineId !== undefined
      ) {
        const wfId = ctx?.workflowId ?? currentThread?.routineId ?? '';
        body = {
          scopeType: 'WORKFLOW',
          scopeId: wfId,
          namespace: `workflow:${wfId}`,
          promptText: trimmed,
          targetOrchestrator,
          ...model,
          ...(currentThread && { chatSessionId: currentThread.id }),
          sourceMessageId,
          workMode: true,
        };
      } else {
        body = {
          scopeType: 'PROJECT',
          namespace: 'default',
          promptText: trimmed,
          targetOrchestrator,
          ...model,
          ...(currentThread && { chatSessionId: currentThread.id }),
          sourceMessageId,
          workMode: true,
        };
      }

      const created = await this.api.createAgentInstruction(body);
      if (currentThread) {
        void this.loadWorkSession(currentThread.id, created.agentJobId ?? undefined);
      }
      this.store.notify(this.translate.instant('INSTRUCTION_CARD.SENT_TOAST'), 'info');
    } catch (error) {
      const msg = apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC'));
      this.errorText.set(msg);
      this.store.notify(msg, 'error');
    } finally {
      this.handingOffId.set(null);
    }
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

  /** Смена модели посреди диалога (история треда сохраняется, у реплик — свой `modelUsed`). */
  async onTargetSelected(nextTarget: ChatTarget): Promise<void> {
    this.selectedTarget.set(nextTarget);
    this.ensureOptionExists(nextTarget);
    const active = this.thread();
    if (!active) return;
    try {
      const updated = await this.api.updateChatThread(active.id, { target: nextTarget });
      this.threadUpdated.emit(updated);
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }

  /** «Подключить модели…» из меню выбора модели: экран провайдеров в пульте или настройки. */
  connectModels(): void {
    if (this.isPhone()) {
      this.openScreen.emit({ kind: 'settings', section: 'providers' });
    } else {
      void this.router.navigate(['/settings'], { queryParams: { tab: 'providers' } });
    }
  }

  /**
   * Команда из меню режима (`/work`, `/read`): только PATCH треда — в ленту ничего не пишется,
   * режим показывает индикатор композера. Черновик и вложения не трогаются.
   */
  async sendCommand(text: string): Promise<void> {
    const accessMode = text.trim() === '/work' ? 'work' : 'read';
    const target = this.selectedTarget();
    if (!target || this.sending()) return;
    this.errorText.set(null);
    try {
      let currentThread = this.thread();
      if (!currentThread) {
        currentThread = await this.api.createChatThread({ target });
        this.threadCreated.emit(currentThread);
      }
      const updated = await this.api.updateChatThread(currentThread.id, { accessMode });
      this.threadUpdated.emit(updated);
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }

  /** Ветка влита в main или отменена: плашка уходит, следующая правка откроет новую ветку. */
  onWorkClosed(): void {
    this.workStateSeq++;
    this.workSession.set(null);
  }

  private async loadWorkSession(threadId: string, jobId: string | undefined): Promise<void> {
    const seq = ++this.workStateSeq;
    const fresh = (): boolean => seq === this.workStateSeq && this.thread()?.id === threadId;
    try {
      const state = await this.api.getChatWork(threadId);
      if (fresh()) this.workSession.set(state.session);
    } catch {
      // Сервер без эндпоинта или сбой — плашки просто нет; ветку видно в «Текущих задачах».
      if (fresh() && !jobId) this.workSession.set(null);
    }
  }

  async submitMessage(submit: ComposerSubmit, isCommand = false): Promise<void> {
    const text = submit.text.trim();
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
          target,
          ...(routineId ? { routineId } : {}),
        });
        this.threadCreated.emit(currentThread);
      }

      const context = this.consoleContext();
      const response = await this.api.postChatMessage(currentThread.id, {
        text,
        inputMode: this.inputMode,
        replyLength: this.replyLength(),
        ...(context && { context }),
        ...(submit.attachments.length > 0 && { attachments: submit.attachments }),
      });
      this.pendingUserText.set(null);
      if (!isCommand) this.composer()?.clearAttachments();
      // `/work` и `/read`, набранные текстом, реплик не создают — приходит только тред.
      if (response.message) this.upsertMessage(response.message);
      if (response.thread) {
        this.threadUpdated.emit(response.thread);
      }
      // V3-18: ответ — реплика `QUEUED`; текст допечатает поток, итог придёт `chat.message`.
      if (response.reply) {
        this.upsertMessage(response.reply);
      }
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
      this.liveToolCalls.update((all) =>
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
