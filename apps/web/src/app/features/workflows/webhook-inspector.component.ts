import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { webhookCurl, type WebhookTokenResponse, type WebhookTriggerInfo } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { apiErrorMessage } from '../../core/api-error';
import { ApiService } from '../../core/api.service';
import { ShellStoreService } from '../../core/shell-store.service';

/**
 * Инспектор `webhook.http.trigger` (V3-15): показывает метод и URL вебхука, статус публикации,
 * одноразовый выпуск/ротацию токена (`secretHash` в БД) и сниппет «Скопировать curl».
 */
@Component({
  selector: 'els-webhook-inspector',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex flex-col gap-2 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2.5 text-xs"
      data-testid="webhook-inspector"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold text-[var(--el-text)]">
          {{ 'WEBHOOK.TITLE' | translate }}
        </span>
        @if (info(); as current) {
          <span
            class="rounded px-1.5 py-0.5 font-mono text-[10px]"
            [class]="
              current.published
                ? 'border border-[var(--el-success)] text-[var(--el-success)]'
                : 'border border-[var(--el-border)] text-[var(--el-text-muted)]'
            "
            data-testid="webhook-published-badge"
          >
            {{ (current.published ? 'WEBHOOK.LIVE' : 'WEBHOOK.DRAFT_HINT') | translate }}
          </span>
        }
      </div>

      @if (loading()) {
        <p class="text-[var(--el-text-muted)]">{{ 'COMMON.LOADING' | translate }}</p>
      } @else if (error(); as err) {
        <p class="text-[var(--el-danger)]" role="alert">{{ err }}</p>
      } @else if (info(); as current) {
        <div class="flex flex-col gap-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span
              class="rounded border border-[var(--el-accent)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--el-accent)]"
              data-testid="webhook-method"
            >
              {{ current.method }}
            </span>
            <code
              class="min-w-0 flex-1 break-all font-mono text-[11px] text-[var(--el-text)]"
              data-testid="webhook-url"
            >
              {{ current.url }}
            </code>
          </div>

          <div class="flex flex-wrap items-center gap-2 text-[11px] text-[var(--el-text-muted)]">
            <span data-testid="webhook-token-state">
              {{ (current.hasToken ? 'WEBHOOK.TOKEN_SET' : 'WEBHOOK.TOKEN_NONE') | translate }}
            </span>
            <span>·</span>
            <span>{{ 'WEBHOOK.RESPOND.' + current.respond | translate }}</span>
            @if (current.hmac) {
              <span>· HMAC</span>
            }
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <pre
            class="overflow-x-auto rounded border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-2 font-mono text-[11px] text-[var(--el-text)]"
            data-testid="webhook-curl"
            >{{ curlCommand() }}</pre>

          <div class="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              class="els-btn"
              data-testid="webhook-copy-curl"
              (click)="copyCurl()"
            >
              {{ (copied() ? 'WEBHOOK.COPIED' : 'WEBHOOK.COPY_CURL') | translate }}
            </button>

            @if (workflowId() && nodeId()) {
              <button
                type="button"
                class="els-btn-primary"
                data-testid="webhook-issue-token"
                [disabled]="issuing()"
                (click)="issueToken()"
              >
                {{
                  (current.hasToken ? 'WEBHOOK.ROTATE_TOKEN' : 'WEBHOOK.ISSUE_TOKEN') | translate
                }}
              </button>
            }
          </div>
        </div>

        @if (issuedToken(); as issued) {
          <div
            class="flex flex-col gap-1 rounded border border-[var(--el-demo)] bg-[rgba(210,153,34,0.12)] p-2"
            data-testid="webhook-issued-box"
          >
            <span class="text-[11px] font-medium text-[var(--el-demo)]">
              {{ 'WEBHOOK.TOKEN_ONCE' | translate }}
            </span>
            <code
              class="break-all font-mono text-[11px] text-[var(--el-text)]"
              data-testid="webhook-issued-token"
            >
              {{ issued.token }}
            </code>
          </div>
        }
      } @else {
        <p class="text-[var(--el-text-muted)]">{{ 'WEBHOOK.EMPTY' | translate }}</p>
      }
    </div>
  `,
})
export class WebhookInspectorComponent {
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);

  readonly workflowId = input<string | null>(null);
  readonly nodeId = input<string | null>(null);
  /** В `/lab` данные передаются напрямую без сетевого запроса. */
  readonly staticInfo = input<WebhookTriggerInfo | null>(null);

  readonly loading = signal(false);
  readonly issuing = signal(false);
  readonly copied = signal(false);
  readonly error = signal<string | null>(null);
  readonly fetchedInfo = signal<WebhookTriggerInfo | null>(null);
  readonly issuedToken = signal<WebhookTokenResponse | null>(null);

  readonly info = computed(() => this.fetchedInfo() ?? this.staticInfo());
  readonly curlCommand = computed(() => {
    const current = this.info();
    return current ? webhookCurl(current, this.issuedToken()?.token) : '';
  });

  private loadSeq = 0;

  constructor() {
    effect(() => {
      const staticVal = this.staticInfo();
      const wfId = this.workflowId();
      const nId = this.nodeId();
      untracked(() => {
        this.issuedToken.set(null);
        this.copied.set(false);
        this.error.set(null);
        if (staticVal || !wfId || !nId) {
          this.fetchedInfo.set(null);
          this.loading.set(false);
          return;
        }
        void this.loadInfo(wfId, nId);
      });
    });
  }

  async copyCurl(): Promise<void> {
    const snippet = this.curlCommand();
    if (!snippet) return;
    try {
      await navigator.clipboard?.writeText(snippet);
      this.copied.set(true);
      this.store.notify(this.translate.instant('WEBHOOK.COPIED'), 'info');
    } catch {
      this.store.notify(this.translate.instant('WEBHOOK.COPY_FAILED'), 'error');
    }
  }

  async issueToken(): Promise<void> {
    const wfId = this.workflowId();
    const nId = this.nodeId();
    if (!wfId || !nId || this.issuing()) return;
    this.issuing.set(true);
    this.error.set(null);
    try {
      const res = await this.api.issueWebhookToken(wfId, nId);
      this.issuedToken.set(res);
      this.fetchedInfo.set(res.info);
    } catch (err) {
      this.error.set(apiErrorMessage(err, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.issuing.set(false);
    }
  }

  private async loadInfo(wfId: string, nId: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading.set(true);
    this.error.set(null);
    try {
      const data = await this.api.getWebhookTriggerInfo(wfId, nId);
      if (this.loadSeq !== seq) return;
      this.fetchedInfo.set(data);
    } catch (err) {
      if (this.loadSeq !== seq) return;
      this.error.set(apiErrorMessage(err, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      if (this.loadSeq === seq) {
        this.loading.set(false);
      }
    }
  }
}
