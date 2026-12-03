import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AiProvider, ProviderType } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';
import { LocalProvidersBannerComponent } from '../local-providers-banner.component';

const PROVIDER_TYPES: readonly ProviderType[] = [
  'ANTHROPIC',
  'GEMINI',
  'OLLAMA',
  'OPENAI_COMPAT',
  'LM_STUDIO',
];

/** ИИ-провайдеры (§14.5): ключи — маскированные поля, значение уходит только в сервер; проверка ключа. */
@Component({
  selector: 'els-providers-tab',
  imports: [FormsModule, TranslatePipe, LocalProvidersBannerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <els-local-providers-banner (connected)="reload()" />
    <table class="w-full text-xs" data-testid="providers-table">
      <thead class="text-left text-[var(--el-text-muted)]">
        <tr>
          <th class="py-1">{{ 'SETTINGS.PROVIDERS.NAME' | translate }}</th>
          <th>{{ 'SETTINGS.PROVIDERS.TYPE' | translate }}</th>
          <th>{{ 'SETTINGS.PROVIDERS.KEY' | translate }}</th>
          <th>{{ 'SETTINGS.PROVIDERS.CHECK' | translate }}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        @for (provider of providers(); track provider.id) {
          <tr class="border-t border-[var(--el-border)]" [attr.data-provider-id]="provider.id">
            <td class="py-1.5">{{ provider.name }}</td>
            <td class="font-mono">{{ provider.type }}</td>
            <td class="font-mono" data-testid="provider-key">
              {{ provider.apiKey?.masked ?? '—' }}
            </td>
            <td>
              @if (provider.lastCheckOk === true) {
                <span class="text-[var(--el-success)]">✓</span>
              } @else if (provider.lastCheckOk === false) {
                <span class="text-[var(--el-danger)]">✗</span>
              }
              <button type="button" class="els-btn ml-1" (click)="check(provider)">
                {{ 'SETTINGS.PROVIDERS.CHECK' | translate }}
              </button>
            </td>
            <td class="text-right">
              @if (replacingKeyFor() === provider.id) {
                <input
                  type="password"
                  name="newKey"
                  autocomplete="off"
                  class="els-input w-40"
                  [(ngModel)]="newKey"
                />
                <button
                  type="button"
                  class="els-btn-primary ml-1"
                  [disabled]="!newKey.trim()"
                  (click)="replaceKey(provider)"
                >
                  {{ 'SETTINGS.SAVE' | translate }}
                </button>
              } @else {
                <button type="button" class="els-btn" (click)="replacingKeyFor.set(provider.id)">
                  {{ 'SETTINGS.PROVIDERS.REPLACE_KEY' | translate }}
                </button>
              }
              <button type="button" class="els-btn ml-1" (click)="toggle(provider)">
                {{ (provider.enabled ? 'SETTINGS.DISABLE' : 'SETTINGS.ENABLE') | translate }}
              </button>
              <button type="button" class="els-btn-danger ml-1" (click)="remove(provider)">
                {{ 'SETTINGS.DELETE' | translate }}
              </button>
            </td>
          </tr>
        } @empty {
          <tr>
            <td colspan="5" class="py-2 text-[var(--el-text-muted)]">
              {{ 'SETTINGS.PROVIDERS.EMPTY' | translate }}
            </td>
          </tr>
        }
      </tbody>
    </table>

    <form class="mt-4 grid grid-cols-2 gap-2 text-xs md:grid-cols-5" (ngSubmit)="create()">
      <select name="type" class="els-input" [(ngModel)]="type">
        @for (item of types; track item) {
          <option [value]="item">{{ item }}</option>
        }
      </select>
      <input
        name="name"
        class="els-input"
        [placeholder]="'SETTINGS.PROVIDERS.NAME' | translate"
        [(ngModel)]="name"
      />
      <input
        name="baseUrl"
        class="els-input"
        placeholder="https://… / http://127.0.0.1:11434 / http://127.0.0.1:1234"
        [(ngModel)]="baseUrl"
      />
      <input
        name="apiKey"
        type="password"
        autocomplete="off"
        data-testid="provider-api-key"
        class="els-input"
        [placeholder]="'SETTINGS.PROVIDERS.KEY' | translate"
        [(ngModel)]="apiKey"
      />
      <button
        type="submit"
        class="els-btn-primary"
        data-testid="provider-add"
        [disabled]="!name.trim()"
      >
        {{ 'SETTINGS.PROVIDERS.ADD' | translate }}
      </button>
    </form>
    @if (message(); as text) {
      <p class="mt-2 text-xs" [class.text-[var(--el-danger)]]="failed()" role="status">
        {{ text }}
      </p>
    }
  `,
})
export class ProvidersTabComponent {
  private readonly api = inject(ApiService);
  readonly types = PROVIDER_TYPES;
  readonly providers = signal<AiProvider[]>([]);
  readonly replacingKeyFor = signal<string | null>(null);
  readonly message = signal<string | null>(null);
  readonly failed = signal(false);
  type: ProviderType = 'ANTHROPIC';
  name = '';
  baseUrl = '';
  apiKey = '';
  newKey = '';

  constructor() {
    void this.reload();
  }

  /** Ошибка загрузки показывается в строке сообщения вкладки (не теряется в консоли). */
  async reload(): Promise<void> {
    try {
      this.providers.set(await this.api.listProviders());
    } catch (error) {
      this.failed.set(true);
      this.message.set(apiErrorMessage(error));
    }
  }

  async create(): Promise<void> {
    const apiKey = this.apiKey.trim();
    const baseUrl = this.baseUrl.trim();
    this.apiKey = '';
    await this.act(async () => {
      await this.api.createProvider({
        type: this.type,
        name: this.name.trim(),
        enabled: true,
        ...(baseUrl && { baseUrl }),
        ...(apiKey && { apiKey }),
      });
      this.name = '';
      this.baseUrl = '';
    });
  }

  async replaceKey(provider: AiProvider): Promise<void> {
    const apiKey = this.newKey.trim();
    this.newKey = '';
    this.replacingKeyFor.set(null);
    await this.act(() => this.api.updateProvider(provider.id, { apiKey }));
  }

  async toggle(provider: AiProvider): Promise<void> {
    await this.act(() => this.api.updateProvider(provider.id, { enabled: !provider.enabled }));
  }

  async remove(provider: AiProvider): Promise<void> {
    await this.act(() => this.api.deleteProvider(provider.id));
  }

  async check(provider: AiProvider): Promise<void> {
    await this.act(async () => {
      const result = await this.api.checkProvider(provider.id);
      this.message.set(result.message ?? (result.ok ? 'OK' : '✗'));
      this.failed.set(!result.ok);
    }, false);
  }

  private async act(action: () => Promise<unknown>, clearMessage = true): Promise<void> {
    if (clearMessage) this.message.set(null);
    try {
      await action();
      await this.reload();
    } catch (error) {
      this.failed.set(true);
      this.message.set(apiErrorMessage(error));
    }
  }
}
