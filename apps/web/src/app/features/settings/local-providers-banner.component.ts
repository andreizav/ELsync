import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import type { LocalProviderDiscovery } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { apiErrorMessage } from '../../core/api-error';
import { ApiService } from '../../core/api.service';

const PRODUCT_NAME: Record<LocalProviderDiscovery['type'], string> = {
  LM_STUDIO: 'LM Studio',
  OLLAMA: 'Ollama',
};

/**
 * Найденные на этой машине, но ещё не подключённые LM Studio / Ollama — подключение в один клик.
 * Ничего не показывает, если локальных серверов нет или они уже подключены.
 */
@Component({
  selector: 'els-local-providers-banner',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Без найденных серверов хост пуст (только комментарии-якоря) и не занимает места.
  host: { class: 'block empty:hidden' },
  template: `
    @for (item of pending(); track item.type) {
      <div
        class="mb-2 flex flex-wrap items-center gap-2 rounded border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-xs"
        data-testid="local-provider-found"
        [attr.data-type]="item.type"
      >
        <span>
          {{
            'SETTINGS.LOCAL_PROVIDERS.FOUND'
              | translate
                : { product: productName(item.type), url: item.baseUrl, count: item.models.length }
          }}
        </span>
        <button
          type="button"
          class="els-btn-primary ml-auto"
          data-testid="local-provider-connect"
          [disabled]="busy() === item.type"
          (click)="connect(item)"
        >
          {{ 'SETTINGS.LOCAL_PROVIDERS.CONNECT' | translate }}
        </button>
      </div>
    }
    @if (error(); as text) {
      <p class="mb-2 text-xs text-[var(--el-danger)]" role="status">{{ text }}</p>
    }
  `,
})
export class LocalProvidersBannerComponent {
  private readonly api = inject(ApiService);
  /** Провайдер создан (тип сервера) — родитель перезагружает список моделей/провайдеров. */
  readonly connected = output<LocalProviderDiscovery['type']>();
  private readonly found = signal<LocalProviderDiscovery[]>([]);
  readonly busy = signal<LocalProviderDiscovery['type'] | null>(null);
  readonly error = signal<string | null>(null);
  readonly pending = computed(() =>
    this.found().filter((d) => d.reachable && d.configuredProviderId === null),
  );

  constructor() {
    void this.refresh();
  }

  productName(type: LocalProviderDiscovery['type']): string {
    return PRODUCT_NAME[type];
  }

  async refresh(): Promise<void> {
    // Автообнаружение — подсказка, а не обязательная функция: сбой просто скрывает баннер.
    const found = await this.api.discoverLocalProviders().catch(() => null);
    this.found.set(Array.isArray(found) ? found : []);
  }

  async connect(item: LocalProviderDiscovery): Promise<void> {
    this.busy.set(item.type);
    this.error.set(null);
    try {
      await this.api.createProvider({
        type: item.type,
        name: PRODUCT_NAME[item.type],
        baseUrl: item.baseUrl,
        enabled: true,
      });
      await this.refresh();
      this.connected.emit(item.type);
    } catch (error) {
      this.error.set(apiErrorMessage(error));
    } finally {
      this.busy.set(null);
    }
  }
}
