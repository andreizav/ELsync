import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import type { Alert, AlertAction } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { VoiceButtonComponent } from '../../shared/voice-button/voice-button.component';
import { apiErrorMessage } from '../../core/api-error';

type AlertFilter = 'ALL' | Alert['status'];

/** Страница алертов: список, действия retry/skip_step/abort_run и свободный ответ (§14.6). */
@Component({
  selector: 'els-alerts-page',
  imports: [FormsModule, TranslatePipe, VoiceButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex h-full flex-col overflow-y-auto bg-[var(--el-bg-canvas)] p-6 text-[var(--el-text)]"
    >
      <div
        class="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--el-border)] pb-4"
      >
        <div>
          <h1 class="text-lg font-semibold">{{ 'ALERTS.TITLE' | translate }}</h1>
          <p class="mt-0.5 text-xs text-[var(--el-text-muted)]">
            {{ 'ALERTS.SUBTITLE' | translate }}
          </p>
        </div>

        <div
          class="flex flex-wrap items-center gap-1.5"
          role="group"
          [attr.aria-label]="'ALERTS.TITLE' | translate"
        >
          @for (f of filters; track f) {
            <button
              type="button"
              class="rounded-[var(--el-radius)] border px-3 py-1.5 text-xs font-medium"
              [class.border-[var(--el-accent)]]="filter() === f"
              [class.bg-[rgba(47,129,247,0.16)]]="filter() === f"
              [class.border-[var(--el-border)]]="filter() !== f"
              [attr.aria-pressed]="filter() === f"
              (click)="filter.set(f)"
            >
              {{ 'ALERTS.FILTER_' + f | translate }}
            </button>
          }
        </div>
      </div>

      <ul class="mt-4 flex flex-col gap-3" role="list">
        @for (alert of filteredAlerts(); track alert.id) {
          <li
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-4"
            [attr.data-alert-id]="alert.id"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="flex items-center gap-2">
                <span
                  class="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold"
                  [class]="
                    alert.severity === 'error'
                      ? 'bg-[rgba(248,81,73,0.16)] text-[var(--el-danger)] border border-[var(--el-danger)]'
                      : 'bg-[rgba(210,153,34,0.16)] text-[var(--el-demo)] border border-[var(--el-demo)]'
                  "
                >
                  <span aria-hidden="true">{{ alert.severity === 'error' ? '✕' : '!' }}</span>
                  <span>{{ alert.severity.toUpperCase() }}</span>
                </span>
                <h2 class="text-sm font-semibold text-[var(--el-text)]">{{ alert.title }}</h2>
              </div>

              <span
                class="rounded border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--el-text-muted)]"
              >
                {{ alert.status }}
              </span>
            </div>

            <p class="mt-2 text-xs text-[var(--el-text)] whitespace-pre-wrap">
              {{ alert.message }}
            </p>

            <dl
              class="mt-3 grid grid-cols-2 gap-2 text-[11px] text-[var(--el-text-muted)] sm:grid-cols-4"
            >
              <div>
                <dt>{{ 'ALERTS.WORKFLOW_ID' | translate }}</dt>
                <dd class="font-mono text-[var(--el-text)] truncate">{{ alert.routineId }}</dd>
              </div>
              <div>
                <dt>{{ 'ALERTS.STEP_ID' | translate }}</dt>
                <dd class="font-mono text-[var(--el-text)] truncate">{{ alert.stepId }}</dd>
              </div>
              <div>
                <dt>{{ 'ALERTS.DEVICE_ID' | translate }}</dt>
                <dd class="font-mono text-[var(--el-text)] truncate">
                  {{ alert.origin.deviceId || ('COMMON.NONE' | translate) }}
                </dd>
              </div>
              <div>
                <dt>{{ 'ALERTS.ACCOUNT_ID' | translate }}</dt>
                <dd class="font-mono text-[var(--el-text)] truncate">
                  {{ alert.origin.accountId || ('COMMON.NONE' | translate) }}
                </dd>
              </div>
            </dl>

            @if (alert.resolution; as res) {
              <p
                class="mt-3 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-3 py-2 text-xs text-[var(--el-text-muted)]"
              >
                {{ 'ALERTS.RESOLVED_BY' | translate: { by: res.resolvedBy, action: res.action } }}
                @if (res.note) {
                  — {{ res.note }}
                }
              </p>
            }

            @if (alert.status === 'OPEN') {
              <div
                class="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--el-border)] pt-3"
              >
                @for (act of alert.actions; track act) {
                  <button
                    type="button"
                    class="rounded-[var(--el-radius)] border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    [class]="
                      act === 'abort_run'
                        ? 'border-[var(--el-danger)] text-[var(--el-danger)] hover:bg-[rgba(248,81,73,0.14)]'
                        : 'border-[var(--el-border)] bg-[var(--el-bg-canvas)] text-[var(--el-text)] hover:border-[var(--el-accent)]'
                    "
                    [disabled]="busyId() === alert.id"
                    (click)="runAction(alert.id, act)"
                  >
                    {{ actionTranslationKey(act) | translate }}
                  </button>
                }
              </div>

              @if (alert.allowFreeText) {
                <form class="mt-3 flex items-center gap-2" (ngSubmit)="sendReply(alert.id)">
                  <label [for]="'alert-reply-' + alert.id" class="visually-hidden">
                    {{ 'ALERTS.REPLY_LABEL' | translate }}
                  </label>
                  <input
                    #replyInput
                    [id]="'alert-reply-' + alert.id"
                    [name]="'reply-' + alert.id"
                    type="text"
                    [value]="replyDraft(alert.id)"
                    (input)="setReplyDraft(alert.id, readInput($event))"
                    [placeholder]="'ALERTS.REPLY_PLACEHOLDER' | translate"
                    class="flex-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-3 py-1.5 text-xs text-[var(--el-text)]"
                  />
                  <els-voice-button
                    [targetInput]="replyInput"
                    (transcribed)="setReplyDraft(alert.id, replyInput.value)"
                  />
                  <button
                    type="submit"
                    [disabled]="busyId() === alert.id || !replyDraft(alert.id).trim()"
                    class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    {{ 'ALERTS.REPLY_SEND' | translate }}
                  </button>
                </form>
              }
            }
          </li>
        } @empty {
          <li
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-8 text-center text-xs text-[var(--el-text-muted)]"
          >
            {{ 'ALERTS.EMPTY' | translate }}
          </li>
        }
      </ul>
    </section>
  `,
})
export class AlertsPageComponent {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly filters: readonly AlertFilter[] = ['ALL', 'OPEN', 'RESOLVING', 'RESOLVED'];
  readonly filter = signal<AlertFilter>('ALL');
  readonly alerts = signal<Alert[]>([]);
  readonly busyId = signal<string | null>(null);
  private readonly replyDrafts = signal<Record<string, string>>({});

  readonly filteredAlerts = computed(() => {
    const f = this.filter();
    const list = this.alerts();
    return f === 'ALL' ? list : list.filter((a) => a.status === f);
  });

  constructor() {
    void this.load();

    this.realtime
      .on('alert.created')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((alert) => {
        this.upsertAlert(alert);
      });

    this.realtime
      .on('alert.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((alert) => {
        this.upsertAlert(alert);
      });
  }

  async load(): Promise<void> {
    try {
      const list = await this.api.listAlerts();
      this.alerts.set(list);
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }

  async runAction(alertId: string, action: AlertAction): Promise<void> {
    this.busyId.set(alertId);
    try {
      const updated = await this.api.applyAlertAction(alertId, { action });
      this.upsertAlert(updated);
      await this.store.refreshOpenAlerts();
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    } finally {
      this.busyId.set(null);
    }
  }

  async sendReply(alertId: string): Promise<void> {
    const text = this.replyDraft(alertId).trim();
    if (!text) return;
    this.busyId.set(alertId);
    try {
      const updated = await this.api.replyAlert(alertId, { text });
      this.upsertAlert(updated);
      this.setReplyDraft(alertId, '');
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    } finally {
      this.busyId.set(null);
    }
  }

  actionTranslationKey(action: AlertAction): string {
    switch (action) {
      case 'retry':
        return 'ALERTS.ACTION_RETRY';
      case 'skip_step':
        return 'ALERTS.ACTION_SKIP_STEP';
      case 'abort_run':
        return 'ALERTS.ACTION_ABORT_RUN';
    }
  }

  replyDraft(alertId: string): string {
    return this.replyDrafts()[alertId] ?? '';
  }

  setReplyDraft(alertId: string, value: string): void {
    this.replyDrafts.update((prev) => ({ ...prev, [alertId]: value }));
  }

  readInput(event: Event): string {
    return (event.target as HTMLInputElement | null)?.value ?? '';
  }

  private upsertAlert(alert: Alert): void {
    this.alerts.update((list) => {
      const idx = list.findIndex((item) => item.id === alert.id);
      if (idx === -1) return [alert, ...list];
      const next = [...list];
      next[idx] = alert;
      return next;
    });
  }
}
