import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { TranslatePipe } from '@ngx-translate/core';
import type { CoreUiStatus } from '../../core/shell-store.service';

function clock(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

/**
 * Рамка «iPhone» пульта (V3-11a): тонкий корпус, Dynamic Island, строка статуса (время,
 * статус ядра) и индикатор «домой». `bare` — на настоящем телефоне (≤ 640 px) корпус не
 * рисуется: экран устройства и есть пульт.
 */
@Component({
  selector: 'els-phone-frame',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full w-full' },
  template: `
    <div
      class="flex h-full w-full flex-col overflow-hidden"
      [class]="
        bare()
          ? 'bg-[var(--el-bg-surface)]'
          : 'rounded-[52px] border border-[#2b3138] bg-[#05070a] p-[9px] shadow-[0_24px_70px_rgba(0,0,0,0.55)]'
      "
      data-testid="phone-frame"
    >
      <div
        class="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--el-bg-surface)]"
        [class.rounded-[44px]]="!bare()"
      >
        <div
          class="relative flex h-11 shrink-0 items-center justify-between px-7 text-[12px] font-semibold text-[var(--el-text)]"
          [class.px-4]="bare()"
          data-testid="phone-status-bar"
        >
          <span class="tabular-nums" data-testid="phone-clock">{{ time() }}</span>
          @if (!bare()) {
            <span
              aria-hidden="true"
              class="absolute left-1/2 top-2.5 h-[26px] w-[96px] -translate-x-1/2 rounded-full bg-black"
            ></span>
          }
          <span
            class="flex items-center gap-1.5"
            role="status"
            [attr.aria-label]="'APP.CORE_STATUS.' + statusKey() | translate"
          >
            <span class="inline-block h-1.5 w-1.5 rounded-full" [class]="dotClass()"></span>
            <span class="font-normal text-[var(--el-text-muted)]">elsync</span>
          </span>
        </div>

        <div class="flex min-h-0 flex-1 flex-col">
          <ng-content />
        </div>

        @if (!bare()) {
          <div class="flex h-5 shrink-0 items-center justify-center" aria-hidden="true">
            <span class="h-1 w-28 rounded-full bg-[var(--el-text-muted)] opacity-40"></span>
          </div>
        }
      </div>
    </div>
  `,
})
export class PhoneFrameComponent {
  readonly coreStatus = input<CoreUiStatus>('offline');
  readonly bare = input(false);
  readonly time = signal(clock());

  constructor() {
    const timer = setInterval(() => this.time.set(clock()), 15_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  statusKey(): string {
    return this.coreStatus().toUpperCase();
  }

  dotClass(): string {
    switch (this.coreStatus()) {
      case 'active':
        return 'bg-[var(--el-success)]';
      case 'degraded':
      case 'restarting':
        return 'bg-[var(--el-demo)]';
      case 'offline':
        return 'bg-[var(--el-danger)]';
    }
  }
}
