import { ChangeDetectionStrategy, Component, effect, inject, input, signal } from '@angular/core';
import type { UserInputRequest } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { UserInputCardComponent } from '../../agent-job/user-input-card.component';

/**
 * Запрос ввода агента в ленте пульта (`ChatCard { type: 'input_request' }`, V3-11): находит
 * запрос по id и показывает `UserInputCard` без сессии задачи (ответ — прямо через API).
 */
@Component({
  selector: 'els-input-request-chat-card',
  imports: [TranslatePipe, UserInputCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (request(); as req) {
      @if (req.status === 'PENDING') {
        <els-user-input-card [request]="req" (answered)="markAnswered()" />
      } @else {
        <div
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3 text-xs text-[var(--el-text-muted)]"
          data-testid="input-request-answered"
        >
          ✓ {{ req.title }} — {{ 'INPUT_REQUEST_CARD.ANSWERED' | translate }}
        </div>
      }
    } @else if (missing()) {
      <span class="text-xs text-[var(--el-text-muted)]">{{
        'INPUT_REQUEST_CARD.NOT_FOUND' | translate
      }}</span>
    }
  `,
})
export class InputRequestChatCardComponent {
  private readonly api = inject(ApiService);

  readonly requestId = input.required<string>();
  /** Запрос уже загружен (лента «Требует внимания» / WS `agent.input_request`). */
  readonly initial = input<UserInputRequest | null>(null);

  readonly request = signal<UserInputRequest | null>(null);
  readonly missing = signal(false);

  constructor() {
    effect(() => {
      const id = this.requestId();
      const given = this.initial();
      if (given?.id === id) this.request.set(given);
      else void this.load(id);
    });
  }

  markAnswered(): void {
    const req = this.request();
    if (req) this.request.set({ ...req, status: 'ANSWERED' });
  }

  private async load(id: string): Promise<void> {
    this.missing.set(false);
    try {
      const list = await this.api.listUserInputRequests();
      if (id !== this.requestId()) return;
      const found = list.find((r) => r.id === id) ?? null;
      this.request.set(found);
      this.missing.set(!found);
    } catch {
      this.missing.set(true);
    }
  }
}
