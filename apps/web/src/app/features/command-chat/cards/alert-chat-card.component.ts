import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Alert, AlertAction } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';
import { RealtimeService } from '../../../core/realtime.service';
import { ShellStoreService } from '../../../core/shell-store.service';

const ACTION_KEYS: Record<AlertAction, string> = {
  retry: 'ALERTS.ACTION_RETRY',
  skip_step: 'ALERTS.ACTION_SKIP_STEP',
  abort_run: 'ALERTS.ACTION_ABORT_RUN',
};

/**
 * Карточка алерта в ленте пульта (`ChatCard { type: 'alert' }`, §16.3, V3-11): Alert & Resume
 * прямо из чата — retry / skip_step / abort_run (`POST /alerts/:id/actions`) или ответ текстом
 * (`POST /alerts/:id/reply`); после решения карточка переходит в RESOLVED (WS `alert.updated`).
 */
@Component({
  selector: 'els-alert-chat-card',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="rounded-[var(--el-radius)] border bg-[var(--el-bg-surface)] p-3 text-xs"
      [class]="
        alert()?.status === 'RESOLVED' ? 'border-[var(--el-border)]' : 'border-[var(--el-danger)]'
      "
      data-testid="alert-card"
      [attr.data-alert-id]="alertId()"
      [attr.data-status]="alert()?.status"
    >
      @if (alert(); as a) {
        <div class="flex flex-wrap items-center gap-2">
          <span aria-hidden="true">⚠</span>
          <span class="font-semibold text-[var(--el-text)]">{{ a.title }}</span>
          <span
            class="ml-auto rounded border px-1.5 py-0.5 text-[10px]"
            [class]="
              a.status === 'RESOLVED'
                ? 'border-[var(--el-success)] text-[var(--el-success)]'
                : 'border-[var(--el-danger)] text-[var(--el-danger)]'
            "
            data-testid="alert-card-status"
            >{{ 'ALERT_CARD.STATUS.' + a.status | translate }}</span
          >
        </div>
        <p class="mt-1 whitespace-pre-wrap text-[var(--el-text-muted)]">{{ a.message }}</p>
        @if (a.status === 'RESOLVED') {
          @if (a.resolution; as res) {
            <p
              class="mt-1 text-[11px] text-[var(--el-text-muted)]"
              data-testid="alert-card-resolution"
            >
              {{ 'ALERTS.RESOLVED_BY' | translate: { by: res.resolvedBy, action: res.action } }}
            </p>
          }
        } @else {
          <div class="mt-2 flex flex-wrap gap-1.5">
            @for (action of a.actions; track action) {
              <button
                type="button"
                class="rounded-[var(--el-radius)] border border-[var(--el-border)] px-2.5 py-1 hover:border-[var(--el-accent)] disabled:opacity-50"
                [attr.data-testid]="'alert-card-action-' + action"
                [disabled]="busy()"
                (click)="act(action)"
              >
                {{ actionKey(action) | translate }}
              </button>
            }
          </div>
          @if (a.allowFreeText) {
            <form class="mt-2 flex gap-1.5" (submit)="$event.preventDefault(); reply()">
              <label [for]="'alert-reply-' + a.id" class="visually-hidden">
                {{ 'ALERT_CARD.REPLY_LABEL' | translate }}
              </label>
              <input
                [id]="'alert-reply-' + a.id"
                type="text"
                class="min-w-0 flex-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 text-xs text-[var(--el-text)]"
                data-testid="alert-card-reply-input"
                [placeholder]="'ALERT_CARD.REPLY_PLACEHOLDER' | translate"
                [value]="replyText()"
                (input)="replyText.set(readInput($event))"
              />
              <button
                type="submit"
                class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-2.5 py-1 font-medium text-white disabled:opacity-50"
                data-testid="alert-card-reply-send"
                [disabled]="busy() || !replyText().trim()"
              >
                {{ 'ALERT_CARD.REPLY_SEND' | translate }}
              </button>
            </form>
          }
        }
        @if (error(); as message) {
          <p class="mt-2 text-[var(--el-danger)]" role="alert">{{ message }}</p>
        }
      } @else if (notFound()) {
        <span class="text-[var(--el-text-muted)]">{{ 'ALERT_CARD.NOT_FOUND' | translate }}</span>
      } @else {
        <span class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</span>
      }
    </div>
  `,
})
export class AlertChatCardComponent {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);

  readonly alertId = input.required<string>();
  /** Алерт уже загружен (лента «Требует внимания») — без лишнего запроса. */
  readonly initial = input<Alert | null>(null);

  readonly alert = signal<Alert | null>(null);
  readonly notFound = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly replyText = signal('');

  constructor() {
    const destroyRef = inject(DestroyRef);
    effect(() => {
      const id = this.alertId();
      const given = this.initial();
      if (given?.id === id) this.alert.set(given);
      else void this.load(id);
    });
    const realtime = inject(RealtimeService);
    for (const type of ['alert.created', 'alert.updated'] as const) {
      realtime
        .on(type)
        .pipe(takeUntilDestroyed(destroyRef))
        .subscribe((a) => {
          if (a.id === this.alertId()) this.alert.set(a);
        });
    }
  }

  actionKey(action: AlertAction): string {
    return ACTION_KEYS[action];
  }

  readInput(event: Event): string {
    return (event.target as HTMLInputElement | null)?.value ?? '';
  }

  async act(action: AlertAction): Promise<void> {
    await this.decide(() => this.api.applyAlertAction(this.alertId(), { action }));
  }

  async reply(): Promise<void> {
    const text = this.replyText().trim();
    if (!text) return;
    const ok = await this.decide(() => this.api.replyAlert(this.alertId(), { text }));
    if (ok) this.replyText.set('');
  }

  private async decide(call: () => Promise<Alert>): Promise<boolean> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.alert.set(await call());
      void this.store.refreshOpenAlerts();
      return true;
    } catch (error) {
      this.error.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  private async load(id: string): Promise<void> {
    this.notFound.set(false);
    try {
      const list = await this.api.listAlerts();
      const found = list.find((a) => a.id === id) ?? null;
      if (id !== this.alertId()) return;
      this.alert.set(found);
      this.notFound.set(!found);
    } catch {
      this.notFound.set(true);
    }
  }
}
