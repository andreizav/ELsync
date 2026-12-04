import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  CHAT_ATTACHMENT_MAX_FILES,
  CHAT_ATTACHMENT_MAX_TOTAL_BYTES,
  ChatReplyLengthSchema,
  type ChatAccessMode,
  type ChatAttachment,
  type ChatReplyLength,
} from '@elsync/shared';
import { estimateTokens } from '@elsync/shared/console-core';
import { MatMenuModule } from '@angular/material/menu';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import type { ChatTargetOption } from '../../core/connected-models.service';
import { VoiceButtonComponent } from '../../shared/voice-button/voice-button.component';
import { ModelPickerComponent, formatContextWindow } from './model-picker.component';

/** Текстовые документы, которые композер читает в браузере (бинарные — через artifactId, V3-20). */
export const ATTACHMENT_ACCEPT =
  '.txt,.md,.markdown,.json,.csv,.tsv,.log,.yaml,.yml,.xml,.html,.htm,.ts,.js,.mjs,.py,.sql,.sh,.toml,.ini,.env.example,text/*,application/json';

/** Отправка из композера: текст и приложенные документы. */
export interface ComposerSubmit {
  text: string;
  attachments: ChatAttachment[];
}

let composerSeq = 0;

function looksBinary(text: string): boolean {
  // NUL в первых 4 КБ — почти наверняка не текст (PDF, изображения, архивы).
  return text.slice(0, 4096).includes('\u0000');
}

function formatSize(bytes: number): string {
  return bytes >= 1024 ? `${Math.max(1, Math.round(bytes / 1024))} КБ` : `${bytes} Б`;
}

/**
 * V3-11b: композер пульта в стиле Gemini / Claude — одно скруглённое поле: сверху вложения,
 * посередине растущий textarea, внизу панель `[+] [модель ▾] … [◔ контекст] [🎙] [↑]`.
 * Enter — отправить, Shift+Enter — новая строка, IME-ввод не отправляет.
 */
@Component({
  selector: 'els-chat-composer',
  imports: [TranslatePipe, MatMenuModule, VoiceButtonComponent, ModelPickerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex flex-col rounded-2xl border border-[var(--el-border)] bg-[var(--el-bg-canvas)] shadow-sm transition-colors focus-within:border-[var(--el-accent)]"
      data-testid="chat-composer-box"
    >
      @if (attachments().length > 0) {
        <ul
          class="flex flex-wrap gap-1.5 px-3 pt-2.5"
          role="list"
          data-testid="composer-attachments"
        >
          @for (doc of attachments(); track doc.name) {
            <li
              class="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--el-border)] bg-[var(--el-bg-surface)] py-1 pl-2 pr-1 text-[11px]"
              data-testid="composer-attachment"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 16 16"
                class="h-3.5 w-3.5 shrink-0 fill-[var(--el-text-muted)]"
              >
                <path
                  d="M4 1.5h5.1L13 5.4V14a.5.5 0 0 1-.5.5h-9A.5.5 0 0 1 3 14V2a.5.5 0 0 1 .5-.5H4Zm5 .9V5.5h3.1L9 2.4Z"
                />
              </svg>
              <span class="truncate">{{ doc.name }}</span>
              <span class="shrink-0 text-[var(--el-text-muted)]">{{ size(doc.sizeBytes) }}</span>
              <button
                type="button"
                class="rounded px-1 text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
                [attr.aria-label]="'CHAT.ATTACH_REMOVE' | translate: { name: doc.name }"
                (click)="removeAttachment(doc.name)"
              >
                ✕
              </button>
            </li>
          }
        </ul>
      }

      <label [for]="inputId" class="visually-hidden">{{ 'CHAT.COMPOSER_LABEL' | translate }}</label>
      <textarea
        #textarea
        [id]="inputId"
        data-testid="chat-composer"
        name="messageText"
        rows="1"
        [value]="text()"
        (input)="onInput($event)"
        (compositionend)="lastCompositionEndAt = $event.timeStamp"
        (keydown)="onKeydown($event)"
        [placeholder]="placeholder() || ('CHAT.COMPOSER_PLACEHOLDER' | translate)"
        class="max-h-48 min-h-11 w-full resize-none bg-transparent px-4 pb-1 pt-3 text-base leading-relaxed text-[var(--el-text)] outline-none placeholder:text-[var(--el-text-muted)]"
      ></textarea>

      <div class="flex min-w-0 items-center gap-1 px-2 pb-2">
        <input
          #fileInput
          type="file"
          multiple
          class="hidden"
          [accept]="accept"
          data-testid="composer-file-input"
          (change)="onFilesPicked($event)"
        />
        <button
          type="button"
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)] disabled:opacity-40"
          [disabled]="attachments().length >= maxFiles"
          [attr.aria-label]="'CHAT.ATTACH' | translate"
          [attr.title]="'CHAT.ATTACH_HINT' | translate: { max: maxFiles, kb: maxKb }"
          data-testid="composer-attach"
          (click)="fileInput.click()"
        >
          <svg aria-hidden="true" viewBox="0 0 20 20" class="h-[18px] w-[18px] fill-current">
            <path
              d="M10 3.5a.9.9 0 0 1 .9.9v4.7h4.7a.9.9 0 1 1 0 1.8h-4.7v4.7a.9.9 0 1 1-1.8 0v-4.7H4.4a.9.9 0 1 1 0-1.8h4.7V4.4a.9.9 0 0 1 .9-.9Z"
            />
          </svg>
        </button>

        <!-- Индикатор режима доступа: смена режима в ленту не пишется, видна только здесь. -->
        <button
          type="button"
          class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 font-mono text-[10px] font-semibold tracking-wide hover:bg-[var(--el-bg-overlay)]"
          [class.border-[var(--el-danger)]]="accessMode() === 'work'"
          [class.text-[var(--el-danger)]]="accessMode() === 'work'"
          [class.border-[var(--el-border)]]="accessMode() !== 'work'"
          [class.text-[var(--el-text-muted)]]="accessMode() !== 'work'"
          [matMenuTriggerFor]="commandMenu"
          [disabled]="busy()"
          [attr.aria-label]="'CHAT.ACCESS.MENU' | translate"
          [attr.title]="
            (accessMode() === 'work' ? 'CHAT.ACCESS.WORK_HINT' : 'CHAT.ACCESS.READ_HINT')
              | translate
          "
          [attr.data-access]="accessMode()"
          data-testid="composer-commands"
        >
          <span
            class="h-1.5 w-1.5 rounded-full"
            [class.bg-[var(--el-danger)]]="accessMode() === 'work'"
            [class.bg-[var(--el-text-muted)]]="accessMode() !== 'work'"
            aria-hidden="true"
          ></span>
          {{
            (accessMode() === 'work' ? 'CHAT.ACCESS.WORK_BADGE' : 'CHAT.ACCESS.READ_BADGE')
              | translate
          }}
        </button>
        <mat-menu #commandMenu="matMenu" xPosition="after" yPosition="above">
          @for (cmd of accessCommands; track cmd.mode) {
            <button
              mat-menu-item
              type="button"
              role="menuitemradio"
              [attr.aria-checked]="accessMode() === cmd.mode"
              [attr.data-testid]="'composer-command-' + cmd.mode"
              [disabled]="cmd.mode === 'work' && !workAllowed() && accessMode() !== 'work'"
              (click)="command.emit(cmd.text)"
            >
              <span class="flex items-start gap-2 text-xs">
                <span class="mt-0.5 w-3 shrink-0 text-[var(--el-accent)]" aria-hidden="true">{{
                  accessMode() === cmd.mode ? '✓' : ''
                }}</span>
                <span class="flex flex-col">
                  <span
                    class="font-mono font-semibold"
                    [class.text-[var(--el-danger)]]="cmd.mode === 'work'"
                    >{{ cmd.text }}</span
                  >
                  <span class="text-[11px] text-[var(--el-text-muted)]">{{
                    (cmd.mode === 'work' && !workAllowed() && accessMode() !== 'work'
                      ? 'CHAT.ACCESS.WORK_DENIED'
                      : cmd.hint
                    ) | translate
                  }}</span>
                </span>
              </span>
            </button>
          }
        </mat-menu>

        <els-model-picker
          [options]="options()"
          [selectedKey]="selectedKey()"
          [unavailable]="targetUnavailable()"
          (selectTarget)="selectTarget.emit($event)"
          (connectModels)="connectModels.emit()"
        />

        <select
          class="h-8 min-w-0 max-w-24 shrink cursor-pointer rounded-full bg-transparent px-2 text-[11px] text-[var(--el-text-muted)] outline-none hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)] focus-visible:ring-1 focus-visible:ring-[var(--el-accent)]"
          data-testid="composer-reply-length"
          [attr.aria-label]="'CHAT.REPLY_LENGTH' | translate"
          [attr.title]="'CHAT.REPLY_LENGTH' | translate"
          (change)="onReplyLength($event)"
        >
          @for (opt of replyLengthOptions; track opt.value) {
            <option [value]="opt.value" [selected]="opt.value === replyLength()">
              {{ opt.label | translate }}
            </option>
          }
        </select>

        <span class="flex-1"></span>

        @if (contextWindow() > 0) {
          <span
            class="inline-flex h-8 items-center gap-1 rounded-full px-1.5 text-[10px] font-mono"
            [class.text-[var(--el-text-muted)]]="contextLevel() === 'ok'"
            [class.text-[var(--el-warning)]]="contextLevel() === 'warning'"
            [class.text-[var(--el-danger)]]="contextLevel() === 'full'"
            [attr.title]="contextHint()"
            [attr.aria-label]="contextHint()"
            [attr.data-level]="contextLevel()"
            data-testid="composer-context"
            role="img"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" class="h-4 w-4 -rotate-90">
              <circle
                cx="10"
                cy="10"
                r="8"
                fill="none"
                stroke="var(--el-border)"
                stroke-width="2.5"
              />
              <circle
                cx="10"
                cy="10"
                r="8"
                fill="none"
                stroke="currentColor"
                stroke-width="2.5"
                stroke-linecap="round"
                [attr.stroke-dasharray]="ringLength"
                [attr.stroke-dashoffset]="ringOffset()"
              />
            </svg>
            <span data-testid="composer-context-percent">{{ contextPercent() }}%</span>
          </span>
        }

        <els-voice-button
          [ghost]="true"
          [targetInput]="textarea"
          (transcribed)="onVoice(textarea.value)"
        />

        <button
          type="button"
          data-testid="chat-send"
          class="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--el-accent)] text-white transition hover:brightness-110 disabled:bg-[var(--el-border)] disabled:text-[var(--el-text-muted)]"
          [disabled]="!canSend()"
          [attr.aria-label]="(busy() ? 'CHAT.REPLYING' : 'CHAT.SEND') | translate"
          [attr.aria-busy]="busy()"
          (click)="submit()"
        >
          @if (busy()) {
            <span aria-hidden="true" class="h-2.5 w-2.5 animate-pulse rounded-sm bg-current"></span>
          } @else {
            <svg aria-hidden="true" viewBox="0 0 20 20" class="h-4 w-4 fill-current">
              <path
                d="M10 3.2c.24 0 .47.1.64.26l5 5a.9.9 0 1 1-1.28 1.28L10.9 6.28V16a.9.9 0 1 1-1.8 0V6.28L5.64 9.74a.9.9 0 0 1-1.28-1.28l5-5A.9.9 0 0 1 10 3.2Z"
              />
            </svg>
          }
        </button>
      </div>
    </div>
    @if (attachError(); as err) {
      <p
        class="mt-1 px-2 text-[11px] text-[var(--el-danger)]"
        role="alert"
        data-testid="composer-attach-error"
      >
        {{ err }}
      </p>
    }
  `,
})
export class ChatComposerComponent {
  private readonly translate = inject(TranslateService);

  readonly text = model('');
  readonly options = input<ChatTargetOption[]>([]);
  readonly selectedKey = input('');
  readonly targetUnavailable = input(false);
  /** Ассистент печатает ответ или запрос в полёте — отправка заблокирована. */
  readonly busy = input(false);
  /** Токены уже занятого контекста (последний ответ: вход + выход), без черновика. */
  readonly usedTokens = input(0);
  readonly placeholder = input('');
  /** Желаемая длина ответа ассистента (сохраняется родителем между сообщениями). */
  readonly replyLength = model<ChatReplyLength>('normal');
  /** Режим доступа треда: `work` подсвечивает кнопку команд красным. */
  readonly accessMode = input<ChatAccessMode>('read');
  /** Выбранной модели разрешён `/work` (CLI с правом WORK в настройках). */
  readonly workAllowed = input(true);
  /** Выбрана команда из меню «/» (`/work`, `/read`) — родитель отправляет её в тред. */
  readonly command = output<string>();
  readonly accessCommands: readonly { mode: ChatAccessMode; text: string; hint: string }[] = [
    { mode: 'work', text: '/work', hint: 'CHAT.ACCESS.WORK_HINT' },
    { mode: 'read', text: '/read', hint: 'CHAT.ACCESS.READ_HINT' },
  ];

  readonly send = output<ComposerSubmit>();
  readonly selectTarget = output<ChatTargetOption>();
  readonly connectModels = output();
  /** Голосовой ввод (для `inputMode: 'voice'`). */
  readonly voiceInput = output<string>();

  readonly attachments = signal<ChatAttachment[]>([]);
  readonly attachError = signal<string | null>(null);
  readonly inputId = `chat-composer-input-${++composerSeq}`;
  readonly accept = ATTACHMENT_ACCEPT;
  readonly maxFiles = CHAT_ATTACHMENT_MAX_FILES;
  readonly replyLengthOptions: readonly { value: ChatReplyLength; label: string }[] = [
    { value: 'short', label: 'CHAT.REPLY_LENGTH_SHORT' },
    { value: 'normal', label: 'CHAT.REPLY_LENGTH_NORMAL' },
    { value: 'long', label: 'CHAT.REPLY_LENGTH_LONG' },
  ];
  readonly maxKb = CHAT_ATTACHMENT_MAX_TOTAL_BYTES / 1024;
  readonly ringLength = 2 * Math.PI * 8;
  lastCompositionEndAt: number | null = null;

  private readonly textarea = viewChild<ElementRef<HTMLTextAreaElement>>('textarea');

  readonly contextWindow = computed(
    () => this.options().find((o) => o.key === this.selectedKey())?.contextWindow ?? 0,
  );
  /** Занято: история (по последнему ответу модели) + черновик + вложения. */
  readonly contextTokens = computed(
    () =>
      this.usedTokens() +
      estimateTokens(this.text()) +
      this.attachments().reduce((sum, a) => sum + estimateTokens(a.text), 0),
  );
  readonly contextRatio = computed(() => {
    const win = this.contextWindow();
    return win > 0 ? this.contextTokens() / win : 0;
  });
  readonly contextPercent = computed(() => Math.min(999, Math.round(this.contextRatio() * 100)));
  readonly contextLevel = computed<'ok' | 'warning' | 'full'>(() => {
    const r = this.contextRatio();
    return r >= 1 ? 'full' : r >= 0.8 ? 'warning' : 'ok';
  });
  readonly ringOffset = computed(() => this.ringLength * (1 - Math.min(1, this.contextRatio())));
  readonly canSend = computed(
    () =>
      !this.busy() &&
      !this.targetUnavailable() &&
      this.selectedKey() !== '' &&
      this.text().trim().length > 0,
  );

  constructor() {
    // Поле растёт по содержимому до max-h (как в Gemini/Claude), в том числе после голоса.
    effect(() => {
      this.text();
      const el = this.textarea()?.nativeElement;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    });
  }

  contextHint(): string {
    return this.translate.instant('CHAT.CONTEXT_HINT', {
      used: formatContextWindow(this.contextTokens()),
      total: formatContextWindow(this.contextWindow()),
      percent: this.contextPercent(),
    });
  }

  size(bytes: number): string {
    return formatSize(bytes);
  }

  onInput(event: Event): void {
    this.text.set((event.target as HTMLTextAreaElement | null)?.value ?? '');
  }

  onReplyLength(event: Event): void {
    const parsed = ChatReplyLengthSchema.safeParse((event.target as HTMLSelectElement).value);
    if (parsed.success) this.replyLength.set(parsed.data);
  }

  onVoice(value: string): void {
    this.text.set(value);
    this.voiceInput.emit(value);
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    if (event.isComposing) return;
    // Safari: keydown Enter приходит сразу после compositionend (WebKit bug 165004).
    if (
      this.lastCompositionEndAt !== null &&
      Math.abs(event.timeStamp - this.lastCompositionEndAt) < 50
    ) {
      return;
    }
    this.submit();
  }

  submit(): void {
    if (!this.canSend()) return;
    this.send.emit({ text: this.text().trim(), attachments: this.attachments() });
  }

  /** Родитель очищает вложения после успешной отправки (текст очищается через `model`). */
  clearAttachments(): void {
    this.attachments.set([]);
    this.attachError.set(null);
  }

  focus(): void {
    this.textarea()?.nativeElement.focus();
  }

  removeAttachment(name: string): void {
    this.attachments.update((list) => list.filter((a) => a.name !== name));
    this.attachError.set(null);
  }

  async onFilesPicked(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement | null;
    const files = Array.from(inputEl?.files ?? []);
    if (inputEl) inputEl.value = '';
    await this.addFiles(files);
  }

  /** Читает файлы как текст с проверкой лимитов; бинарные и слишком большие — с ошибкой. */
  async addFiles(files: readonly File[]): Promise<void> {
    this.attachError.set(null);
    let list = [...this.attachments()];
    let total = list.reduce((sum, a) => sum + a.sizeBytes, 0);
    for (const file of files) {
      if (list.length >= this.maxFiles) {
        this.attachError.set(
          this.translate.instant('CHAT.ATTACH_TOO_MANY', { max: this.maxFiles }),
        );
        break;
      }
      if (total + file.size > CHAT_ATTACHMENT_MAX_TOTAL_BYTES) {
        this.attachError.set(
          this.translate.instant('CHAT.ATTACH_TOO_BIG', { name: file.name, kb: this.maxKb }),
        );
        continue;
      }
      const text = await file.text();
      if (looksBinary(text)) {
        this.attachError.set(this.translate.instant('CHAT.ATTACH_NOT_TEXT', { name: file.name }));
        continue;
      }
      list = [
        ...list.filter((a) => a.name !== file.name),
        {
          name: file.name.slice(0, 200),
          mimeType: file.type || 'text/plain',
          sizeBytes: file.size,
          text,
        },
      ];
      total = list.reduce((sum, a) => sum + a.sizeBytes, 0);
    }
    this.attachments.set(list);
  }
}
