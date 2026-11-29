import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { VoiceButtonComponent } from '../../shared/voice-button/voice-button.component';
import { AgentJobSession, messageText } from './agent-job.session';
import { UserInputCardComponent } from './user-input-card.component';

/**
 * Лента агентской задачи: стрим агента, открытые карточки запросов и поле сообщения
 * (текст/🎙). С `nodeId` — чат правок конкретного узла (`EDIT_NODE` в той же сессии, `--resume`).
 */
@Component({
  selector: 'els-agent-job-feed',
  imports: [FormsModule, TranslatePipe, VoiceButtonComponent, UserInputCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex h-full min-h-0 flex-col gap-2 text-xs">
      <ol
        class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-1"
        data-testid="job-feed"
        aria-live="polite"
      >
        @for (message of visibleMessages(); track message.id) {
          <li
            class="rounded-[var(--el-radius)] px-2 py-1.5"
            [class.bg-[var(--el-bg-overlay)]]="message.role === 'user'"
            [class.text-[var(--el-text-muted)]]="
              message.role === 'tool' || message.kind === 'progress'
            "
            [attr.data-role]="message.role"
          >
            <span class="mr-1 font-semibold">{{ 'JOB.ROLE.' + message.role | translate }}:</span>
            <span class="whitespace-pre-wrap">{{ text(message) }}</span>
          </li>
        } @empty {
          <li class="text-[var(--el-text-muted)]">{{ 'JOB.FEED_EMPTY' | translate }}</li>
        }
      </ol>

      @for (request of session.pendingRequests(); track request.id) {
        <els-user-input-card [request]="request" />
      }

      @if (!session.terminal()) {
        <form class="flex items-end gap-2" (ngSubmit)="send()">
          <textarea
            #messageArea
            name="message"
            rows="2"
            data-testid="job-message-input"
            class="min-w-0 flex-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1.5"
            [placeholder]="
              (nodeId() ? 'JOB.NODE_CHAT_PLACEHOLDER' : 'JOB.CHAT_PLACEHOLDER') | translate
            "
            [(ngModel)]="draft"
            (input)="inputMode = 'text'"
          ></textarea>
          <els-voice-button
            [targetInput]="messageArea"
            (transcribed)="onVoice(messageArea.value)"
          />
          <button
            type="submit"
            class="els-btn-primary"
            data-testid="job-message-send"
            [disabled]="!draft.trim() || session.busy() === 'send'"
          >
            {{ 'JOB.SEND' | translate }}
          </button>
        </form>
      }
    </div>
  `,
})
export class AgentJobFeedComponent {
  readonly session = inject(AgentJobSession);
  /** Чат узла: только его сообщения, отправка с `nodeId`. */
  readonly nodeId = input<string | null>(null);

  draft = '';
  inputMode: 'text' | 'voice' = 'text';

  readonly visibleMessages = computed(() => {
    const nodeId = this.nodeId();
    const messages = this.session.messages();
    return nodeId ? messages.filter((m) => m.nodeId === nodeId) : messages;
  });

  readonly text = messageText;

  onVoice(value: string): void {
    this.draft = value;
    this.inputMode = 'voice';
  }

  async send(): Promise<void> {
    const text = this.draft;
    if (await this.session.send(text, this.inputMode, this.nodeId() ?? undefined)) {
      this.draft = '';
      this.inputMode = 'text';
    }
  }
}
