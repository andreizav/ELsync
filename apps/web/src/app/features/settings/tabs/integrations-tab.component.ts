import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { GoogleAccountView } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';

/**
 * Интеграции Google (§13.5): аккаунты, скоупы, подключение (OAuth loopback) и дозапрос
 * `drive.readonly` — только по явному подтверждению с причиной (пишется в AuditLog).
 */
@Component({
  selector: 'els-integrations-tab',
  imports: [FormsModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-3 text-xs">
      @for (account of accounts(); track account.id) {
        <div
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] p-3"
          [attr.data-account]="account.accountEmail"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold">{{ account.accountEmail }}</span>
            <button type="button" class="els-btn-danger" (click)="remove(account)">
              {{ 'SETTINGS.DELETE' | translate }}
            </button>
          </div>
          <p class="mt-1 font-mono text-[11px] text-[var(--el-text-muted)]">
            {{ account.scopes.join(' ') }}
          </p>
          @if (!account.hasDriveReadonly) {
            @if (upgradingFor() === account.id) {
              <p class="mt-2 text-[var(--el-demo)]">
                {{ 'SETTINGS.GOOGLE.UPGRADE_WARNING' | translate }}
              </p>
              <div class="mt-1 flex gap-2">
                <input
                  name="reason"
                  class="els-input flex-1"
                  [placeholder]="'SETTINGS.GOOGLE.REASON' | translate"
                  [(ngModel)]="reason"
                />
                <button
                  type="button"
                  class="els-btn-primary"
                  [disabled]="!reason.trim()"
                  (click)="upgrade(account)"
                >
                  {{ 'SETTINGS.GOOGLE.CONFIRM_UPGRADE' | translate }}
                </button>
              </div>
            } @else {
              <button type="button" class="els-btn mt-2" (click)="upgradingFor.set(account.id)">
                {{ 'SETTINGS.GOOGLE.REQUEST_READONLY' | translate }}
              </button>
            }
          }
        </div>
      } @empty {
        <p class="text-[var(--el-text-muted)]">{{ 'SETTINGS.GOOGLE.EMPTY' | translate }}</p>
      }
      <div>
        <button type="button" class="els-btn-primary" (click)="connect()">
          {{ 'SETTINGS.GOOGLE.CONNECT' | translate }}
        </button>
      </div>
      @if (message(); as text) {
        <p class="text-[var(--el-danger)]" role="alert">{{ text }}</p>
      }
    </div>
  `,
})
export class IntegrationsTabComponent {
  private readonly api = inject(ApiService);
  readonly accounts = signal<GoogleAccountView[]>([]);
  readonly upgradingFor = signal<string | null>(null);
  readonly message = signal<string | null>(null);
  reason = '';

  constructor() {
    void this.reload();
  }

  async reload(): Promise<void> {
    this.accounts.set(await this.api.listGoogleAccounts().catch(() => []));
  }

  async connect(): Promise<void> {
    await this.act(async () => {
      const { authUrl } = await this.api.getGoogleAuthUrl();
      window.open(authUrl, '_blank', 'noopener');
    });
  }

  async upgrade(account: GoogleAccountView): Promise<void> {
    await this.act(async () => {
      const { authUrl } = await this.api.requestGoogleScopeUpgrade(account.id, {
        scope: 'drive.readonly',
        reason: this.reason.trim(),
      });
      this.reason = '';
      this.upgradingFor.set(null);
      window.open(authUrl, '_blank', 'noopener');
    });
  }

  async remove(account: GoogleAccountView): Promise<void> {
    await this.act(() => this.api.deleteGoogleAccount(account.id));
  }

  private async act(action: () => Promise<unknown>): Promise<void> {
    this.message.set(null);
    try {
      await action();
      await this.reload();
    } catch (error) {
      this.message.set(apiErrorMessage(error));
    }
  }
}
