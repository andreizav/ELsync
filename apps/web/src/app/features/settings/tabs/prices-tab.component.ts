import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ModelPriceView } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';
import { loadModelOptions, type ModelOption } from './provider-models';

/** Цены моделей (§11.3): вводятся вручную за 1M токенов; без цены costUsd = null. */
@Component({
  selector: 'els-prices-tab',
  imports: [FormsModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <table class="w-full text-xs">
      <thead class="text-left text-[var(--el-text-muted)]">
        <tr>
          <th class="py-1">{{ 'SETTINGS.PRICES.MODEL' | translate }}</th>
          <th>{{ 'SETTINGS.PRICES.INPUT' | translate }}</th>
          <th>{{ 'SETTINGS.PRICES.OUTPUT' | translate }}</th>
          <th>{{ 'SETTINGS.PRICES.CACHE_READ' | translate }}</th>
          <th>{{ 'SETTINGS.PRICES.CACHE_WRITE' | translate }}</th>
        </tr>
      </thead>
      <tbody>
        @for (price of prices(); track price.id) {
          <tr class="border-t border-[var(--el-border)] font-mono">
            <td class="py-1">{{ price.provider }} · {{ price.modelId }}</td>
            <td>{{ price.inputPerMTok }}</td>
            <td>{{ price.outputPerMTok }}</td>
            <td>{{ price.cacheReadPerMTok ?? '—' }}</td>
            <td>{{ price.cacheWritePerMTok ?? '—' }}</td>
          </tr>
        } @empty {
          <tr>
            <td colspan="5" class="py-2 text-[var(--el-text-muted)]">
              {{ 'SETTINGS.PRICES.EMPTY' | translate }}
            </td>
          </tr>
        }
      </tbody>
    </table>
    <form class="mt-4 grid grid-cols-2 gap-2 text-xs md:grid-cols-6" (ngSubmit)="save()">
      <select name="model" class="els-input md:col-span-2" [(ngModel)]="modelKey">
        <option value="">{{ 'SETTINGS.PRICES.MODEL' | translate }}</option>
        @for (option of options(); track option.key) {
          <option [value]="option.key">{{ option.label }}</option>
        }
      </select>
      <input
        name="input"
        type="number"
        min="0"
        step="0.01"
        class="els-input"
        [placeholder]="'SETTINGS.PRICES.INPUT' | translate"
        [(ngModel)]="input"
      />
      <input
        name="output"
        type="number"
        min="0"
        step="0.01"
        class="els-input"
        [placeholder]="'SETTINGS.PRICES.OUTPUT' | translate"
        [(ngModel)]="output"
      />
      <input
        name="cacheRead"
        type="number"
        min="0"
        step="0.01"
        class="els-input"
        [placeholder]="'SETTINGS.PRICES.CACHE_READ' | translate"
        [(ngModel)]="cacheRead"
      />
      <button
        type="submit"
        class="els-btn-primary"
        [disabled]="!modelKey || input === null || output === null"
      >
        {{ 'SETTINGS.SAVE' | translate }}
      </button>
    </form>
    @if (message(); as text) {
      <p class="mt-2 text-xs text-[var(--el-danger)]" role="alert">{{ text }}</p>
    }
  `,
})
export class PricesTabComponent {
  private readonly api = inject(ApiService);
  readonly prices = signal<ModelPriceView[]>([]);
  readonly options = signal<ModelOption[]>([]);
  readonly message = signal<string | null>(null);
  modelKey = '';
  input: number | null = null;
  output: number | null = null;
  cacheRead: number | null = null;

  constructor() {
    void this.reload();
    void loadModelOptions(this.api).then((options) => this.options.set(options));
  }

  async reload(): Promise<void> {
    this.prices.set(await this.api.listModelPrices().catch(() => []));
  }

  async save(): Promise<void> {
    const option = this.options().find((o) => o.key === this.modelKey);
    if (!option || this.input === null || this.output === null) return;
    this.message.set(null);
    try {
      await this.api.putModelPrice(option.provider.type, option.ref.modelId, {
        inputPerMTok: this.input,
        outputPerMTok: this.output,
        ...(this.cacheRead !== null && { cacheReadPerMTok: this.cacheRead }),
      });
      await this.reload();
    } catch (error) {
      this.message.set(apiErrorMessage(error));
    }
  }
}
