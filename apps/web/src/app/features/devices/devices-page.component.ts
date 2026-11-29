import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { Device, DeviceCategory } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';

type CategoryTab = 'ALL' | DeviceCategory;

/** Заглушка экрана устройств (Фаза 1 — локальный сервер, §14.6). */
@Component({
  selector: 'els-devices-page',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex h-full flex-col overflow-y-auto bg-[var(--el-bg-canvas)] p-6 text-[var(--el-text)]"
    >
      <div class="border-b border-[var(--el-border)] pb-4">
        <h1 class="text-lg font-semibold">{{ 'DEVICES.TITLE' | translate }}</h1>
        <p class="mt-0.5 text-xs text-[var(--el-text-muted)]">
          {{ 'DEVICES.SUBTITLE' | translate }}
        </p>
      </div>

      <div
        class="mt-4 flex flex-wrap gap-1.5"
        role="group"
        [attr.aria-label]="'DEVICES.TITLE' | translate"
      >
        @for (cat of categories; track cat) {
          <button
            type="button"
            class="rounded-[var(--el-radius)] border px-3 py-1.5 text-xs font-medium"
            [class.border-[var(--el-accent)]]="activeCategory() === cat"
            [class.bg-[rgba(47,129,247,0.16)]]="activeCategory() === cat"
            [class.border-[var(--el-border)]]="activeCategory() !== cat"
            [attr.aria-pressed]="activeCategory() === cat"
            (click)="activeCategory.set(cat)"
          >
            {{ 'DEVICES.CATEGORY.' + cat | translate }}
          </button>
        }
      </div>

      <ul class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" role="list">
        @for (device of filtered(); track device.id) {
          <li
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-4"
          >
            <div class="flex items-start justify-between gap-2">
              <div>
                <h2 class="text-sm font-semibold text-[var(--el-text)]">{{ device.name }}</h2>
                <p class="mt-0.5 text-xs text-[var(--el-text-muted)]">
                  {{ 'DEVICES.CATEGORY.' + device.category | translate }}
                </p>
              </div>
              <span
                class="rounded border px-2 py-0.5 text-[11px] font-medium"
                [class]="
                  device.status === 'ONLINE'
                    ? 'border-[var(--el-success)] text-[var(--el-success)]'
                    : 'border-[var(--el-border)] text-[var(--el-text-muted)]'
                "
              >
                {{ 'DEVICES.STATUS_' + device.status | translate }}
              </span>
            </div>

            <dl class="mt-3 flex flex-col gap-1 text-xs">
              <div class="flex justify-between gap-2">
                <dt class="text-[var(--el-text-muted)]">{{ 'DEVICES.POLICY' | translate }}</dt>
                <dd class="font-mono">{{ device.networkPolicy }}</dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-[var(--el-text-muted)]">
                  {{ 'DEVICES.CAPABILITIES' | translate }}
                </dt>
                <dd class="font-mono text-right">
                  {{
                    device.capabilities.length
                      ? device.capabilities.join(', ')
                      : ('COMMON.NONE' | translate)
                  }}
                </dd>
              </div>
            </dl>
          </li>
        } @empty {
          <li
            class="col-span-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-8 text-center text-xs text-[var(--el-text-muted)]"
          >
            {{ 'DEVICES.EMPTY' | translate }}
          </li>
        }
      </ul>

      <p
        class="mt-6 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-4 py-3 text-xs text-[var(--el-text-muted)]"
      >
        {{ 'DEVICES.PHASE2_NOTE' | translate }}
      </p>
    </section>
  `,
})
export class DevicesPageComponent {
  private readonly api = inject(ApiService);

  readonly categories: readonly CategoryTab[] = [
    'ALL',
    'SERVER',
    'CONTROL_CONSOLE',
    'EXTERNAL_HDD',
    'MOBILE_PHONE',
    'LAN_ONLY',
    'SPECIALIZED',
  ];
  readonly activeCategory = signal<CategoryTab>('ALL');
  readonly devices = signal<Device[]>([]);

  readonly filtered = computed(() => {
    const cat = this.activeCategory();
    const list = this.devices();
    return cat === 'ALL' ? list : list.filter((d) => d.category === cat);
  });

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    try {
      this.devices.set(await this.api.listDevices());
    } catch {
      this.devices.set([]);
    }
  }
}
