import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  MAGNITUDE_DEFAULT_BASE_URL,
  MAGNITUDE_DEFAULT_MODEL_ID,
  type AiProvider,
  type DiscoveredModel,
  type MagnitudeConfig,
  type ProviderType,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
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

    <section
      class="mb-4 rounded border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3 text-xs"
      data-testid="magnitude-card"
    >
      <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 font-medium">
          <span>{{ 'SETTINGS.MAGNITUDE.TITLE' | translate }}</span>
          <span class="rounded bg-[var(--el-bg-elevated)] px-1.5 py-0.5 text-[10px]">Local</span>
        </div>
        <label class="flex items-center gap-1.5">
          <input type="checkbox" name="magEnabled" [(ngModel)]="magEnabled" />
          <span>{{ 'SETTINGS.MAGNITUDE.ENABLED' | translate }}</span>
        </label>
      </div>
      <div class="grid gap-2 md:grid-cols-2">
        <div>
          <label class="mb-1 block text-[var(--el-text-muted)]">
            {{ 'SETTINGS.MAGNITUDE.BASE_URL' | translate }}
          </label>
          <input
            name="magBaseUrl"
            data-testid="magnitude-base-url"
            class="els-input w-full"
            [(ngModel)]="magBaseUrl"
          />
          <p class="mt-0.5 text-[11px] text-[var(--el-text-muted)]">
            {{ 'SETTINGS.MAGNITUDE.DOCKER_HINT' | translate }}
          </p>
        </div>
        <div>
          <label class="mb-1 block text-[var(--el-text-muted)]">
            {{ 'SETTINGS.MAGNITUDE.MODEL' | translate }}
          </label>
          @if (magModels().length > 0) {
            <select
              name="magModelId"
              data-testid="magnitude-model-select"
              class="els-input w-full"
              [(ngModel)]="magModelId"
            >
              @for (m of magModels(); track m.id) {
                <option [value]="m.id">{{ m.displayName ?? m.id }}</option>
              }
            </select>
          } @else {
            <input
              name="magModelId"
              data-testid="magnitude-model-input"
              class="els-input w-full"
              [(ngModel)]="magModelId"
            />
          }
        </div>
      </div>
      <div class="mt-2 flex flex-wrap items-center gap-3">
        <label class="flex items-center gap-1">
          <input type="checkbox" name="magTier1" [(ngModel)]="magTier1" />
          <span>{{ 'SETTINGS.MAGNITUDE.TIER1' | translate }}</span>
        </label>
        <label class="flex items-center gap-1">
          <input type="checkbox" name="magAlerts" [(ngModel)]="magAlerts" />
          <span>{{ 'SETTINGS.MAGNITUDE.ALERTS' | translate }}</span>
        </label>
        <label class="flex items-center gap-1">
          <input type="checkbox" name="magFallback" [(ngModel)]="magFallback" />
          <span>{{ 'SETTINGS.MAGNITUDE.FALLBACK' | translate }}</span>
        </label>
      </div>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="els-btn"
          data-testid="magnitude-test"
          [disabled]="magTesting()"
          (click)="testMagnitude()"
        >
          {{ 'SETTINGS.MAGNITUDE.TEST' | translate }}
        </button>
        <button
          type="button"
          class="els-btn-primary"
          data-testid="magnitude-save"
          [disabled]="magSaving()"
          (click)="saveMagnitude()"
        >
          {{ 'SETTINGS.SAVE' | translate }}
        </button>
        @if (magStatus(); as st) {
          <span
            class="text-xs"
            [class.text-[var(--el-success)]]="magStatusOk()"
            [class.text-[var(--el-danger)]]="!magStatusOk()"
            role="status"
          >
            {{ st }}
          </span>
        }
      </div>
    </section>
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
        placeholder="https://… / http://127.0.0.1:10100/inference/v1 / http://127.0.0.1:11434"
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
  private readonly translate = inject(TranslateService);
  readonly types = PROVIDER_TYPES;
  readonly providers = signal<AiProvider[]>([]);
  readonly replacingKeyFor = signal<string | null>(null);
  readonly message = signal<string | null>(null);
  readonly failed = signal(false);
  readonly magModels = signal<DiscoveredModel[]>([]);
  readonly magTesting = signal(false);
  readonly magSaving = signal(false);
  readonly magStatus = signal<string | null>(null);
  readonly magStatusOk = signal(true);
  magProviderId: string | null = null;
  magEnabled = true;
  magBaseUrl = MAGNITUDE_DEFAULT_BASE_URL;
  magModelId = MAGNITUDE_DEFAULT_MODEL_ID;
  magTier1 = true;
  magAlerts = true;
  magFallback = true;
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
      const list = await this.api.listProviders();
      this.providers.set(list);
      this.syncMagnitudeFromProviders(list);
    } catch (error) {
      this.failed.set(true);
      this.message.set(apiErrorMessage(error));
    }
  }

  private syncMagnitudeFromProviders(list: readonly AiProvider[]): void {
    const existing = list.find((p) => p.type === 'LM_STUDIO');
    if (!existing) {
      this.magProviderId = null;
      return;
    }
    this.magProviderId = existing.id;
    this.magEnabled = existing.enabled;
    if (existing.baseUrl) this.magBaseUrl = existing.baseUrl;
    const cfg = existing.config as MagnitudeConfig | null;
    if (cfg?.defaultModelId) this.magModelId = cfg.defaultModelId;
    if (cfg?.roleAssignments) {
      this.magTier1 = cfg.roleAssignments.tier1Subagent;
      this.magAlerts = cfg.roleAssignments.alertResolver;
      this.magFallback = cfg.roleAssignments.fallbackProvider;
    }
  }

  async testMagnitude(): Promise<void> {
    this.magTesting.set(true);
    this.magStatus.set(null);
    try {
      const res = await this.api.testMagnitudeProvider(this.magBaseUrl);
      this.magStatusOk.set(res.ok);
      if (res.ok) {
        this.magModels.set(res.models);
        if (res.models.length > 0 && !res.models.some((m) => m.id === this.magModelId)) {
          const preferred = res.models.find((m) =>
            (m.displayName ?? m.id).toLowerCase().includes('qwen3.8'),
          );
          this.magModelId = preferred?.id ?? res.models[0]?.id ?? this.magModelId;
        }
        this.magStatus.set(
          this.translate.instant('SETTINGS.MAGNITUDE.CONNECTED', {
            latency: res.latencyMs ?? 0,
          }),
        );
      } else {
        this.magStatus.set(res.error ?? 'Connection failed');
      }
    } catch (error) {
      this.magStatusOk.set(false);
      this.magStatus.set(apiErrorMessage(error));
    } finally {
      this.magTesting.set(false);
    }
  }

  async saveMagnitude(): Promise<void> {
    this.magSaving.set(true);
    this.magStatus.set(null);
    const config: MagnitudeConfig = {
      defaultModelId: this.magModelId.trim() || MAGNITUDE_DEFAULT_MODEL_ID,
      roleAssignments: {
        tier1Subagent: this.magTier1,
        alertResolver: this.magAlerts,
        fallbackProvider: this.magFallback,
      },
    };
    try {
      if (this.magProviderId) {
        await this.api.updateProvider(this.magProviderId, {
          name: 'Magnitude',
          baseUrl: this.magBaseUrl.trim() || MAGNITUDE_DEFAULT_BASE_URL,
          enabled: this.magEnabled,
          config,
        });
      } else {
        await this.api.createProvider({
          type: 'LM_STUDIO',
          name: 'Magnitude',
          baseUrl: this.magBaseUrl.trim() || MAGNITUDE_DEFAULT_BASE_URL,
          enabled: this.magEnabled,
          config,
        });
      }
      await this.reload();
      this.magStatusOk.set(true);
      this.magStatus.set(this.translate.instant('SETTINGS.MAGNITUDE.SAVED'));
    } catch (error) {
      this.magStatusOk.set(false);
      this.magStatus.set(apiErrorMessage(error));
    } finally {
      this.magSaving.set(false);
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
