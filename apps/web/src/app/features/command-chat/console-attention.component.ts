import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Alert, UserInputRequest } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import { AlertChatCardComponent } from './cards/alert-chat-card.component';
import { InputRequestChatCardComponent } from './cards/input-request-chat-card.component';

/**
 * «Требует внимания» над лентой пульта (§16.3, V3-11): открытые алерты (`GET /alerts?status=OPEN`,
 * WS `alert.created`) и ожидающие запросы агентов (`GET /user-input-requests?status=PENDING`,
 * WS `agent.input_request`) — интерактивными карточками. Решённое остаётся видно до перезагрузки.
 */
@Component({
  selector: 'els-console-attention',
  imports: [TranslatePipe, AlertChatCardComponent, InputRequestChatCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (total() > 0) {
      <section
        class="border-b border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-3 py-2"
        [attr.aria-label]="'CONSOLE.ATTENTION' | translate"
        data-testid="console-attention"
      >
        <div class="mx-auto flex max-w-3xl flex-col gap-2">
          <button
            type="button"
            class="flex items-center gap-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--el-text-muted)]"
            [attr.aria-expanded]="expanded()"
            data-testid="console-attention-toggle"
            (click)="expanded.set(!expanded())"
          >
            <span aria-hidden="true">{{ expanded() ? '▾' : '▸' }}</span>
            {{ 'CONSOLE.ATTENTION' | translate }}
            <span
              class="rounded-full bg-[var(--el-danger)] px-1.5 text-[10px] font-semibold text-white"
              >{{ total() }}</span
            >
          </button>
          @if (expanded()) {
            <div class="flex max-h-[40vh] flex-col gap-2 overflow-y-auto">
              @for (a of alerts(); track a.id) {
                <els-alert-chat-card [alertId]="a.id" [initial]="a" />
              }
              @for (r of requests(); track r.id) {
                <els-input-request-chat-card [requestId]="r.id" [initial]="r" />
              }
            </div>
          }
        </div>
      </section>
    }
  `,
})
export class ConsoleAttentionComponent {
  private readonly api = inject(ApiService);

  readonly alerts = signal<Alert[]>([]);
  readonly requests = signal<UserInputRequest[]>([]);
  readonly expanded = signal(true);
  readonly total = computed(() => this.alerts().length + this.requests().length);

  constructor() {
    const destroyRef = inject(DestroyRef);
    const realtime = inject(RealtimeService);
    void this.load();
    realtime
      .on('alert.created')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((a) => {
        if (a.status === 'OPEN' && !this.alerts().some((x) => x.id === a.id)) {
          this.alerts.update((prev) => [a, ...prev]);
        }
      });
    realtime
      .on('agent.input_request')
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((r) => {
        if (r.status === 'PENDING' && !this.requests().some((x) => x.id === r.id)) {
          this.requests.update((prev) => [r, ...prev]);
        }
      });
  }

  async load(): Promise<void> {
    const [alerts, requests] = await Promise.all([
      this.api.listAlerts('OPEN').catch(() => [] as Alert[]),
      this.api.listUserInputRequests({ status: 'PENDING' }).catch(() => [] as UserInputRequest[]),
    ]);
    this.alerts.set(Array.isArray(alerts) ? alerts : []);
    this.requests.set(Array.isArray(requests) ? requests : []);
  }
}
