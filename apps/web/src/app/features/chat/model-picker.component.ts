import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import { TranslatePipe } from '@ngx-translate/core';
import type { ChatTargetGroup, ChatTargetOption } from '../../core/connected-models.service';

const GROUP_ORDER: readonly ChatTargetGroup[] = ['local', 'cloud', 'cli'];

/** «32K», «200K», «1M» — компактная запись окна контекста. */
export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

/**
 * V3-11b: выбор модели в композере — чип с именем модели и меню по группам (локальные, облачные,
 * CLI-агенты), как в Gemini / Claude. В списке — только реально подключённые модели
 * (`ConnectedModelsService`); внизу — переход к подключению провайдеров.
 */
@Component({
  selector: 'els-model-picker',
  imports: [MatMenuModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      class="inline-flex max-w-52 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
      [class.text-[var(--el-danger)]]="unavailable()"
      [matMenuTriggerFor]="menu"
      [attr.aria-label]="'CHAT.MODEL_PICKER_ARIA' | translate: { model: chipLabel() }"
      data-testid="chat-target-select"
      [attr.data-selected]="selectedKey()"
    >
      @if (selected()?.group === 'local') {
        <span
          aria-hidden="true"
          class="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--el-success)]"
        ></span>
      }
      <span class="truncate">{{ chipLabel() }}</span>
      <svg aria-hidden="true" viewBox="0 0 16 16" class="h-3 w-3 shrink-0 fill-current">
        <path
          d="M4.2 6.2a.75.75 0 0 1 1.06 0L8 8.94l2.74-2.74a.75.75 0 1 1 1.06 1.06L8.53 10.53a.75.75 0 0 1-1.06 0L4.2 7.26a.75.75 0 0 1 0-1.06Z"
        />
      </svg>
    </button>

    <mat-menu
      #menu="matMenu"
      class="els-model-menu"
      xPosition="after"
      yPosition="above"
      (closed)="query.set('')"
    >
      @if (options().length >= 8) {
        <div class="px-2.5 pb-1.5 pt-1" (click)="$event.stopPropagation()">
          <input
            type="search"
            class="els-input w-full"
            data-testid="model-picker-search"
            [placeholder]="'CHAT.MODEL_SEARCH' | translate"
            [value]="query()"
            (input)="onSearch($event)"
            (keydown)="$event.stopPropagation()"
          />
        </div>
      }
      @for (group of groups(); track group.key) {
        <div
          class="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--el-text-muted)]"
          (click)="$event.stopPropagation()"
        >
          {{ 'CHAT.MODEL_GROUP.' + group.key | translate }}
        </div>
        @for (opt of group.options; track opt.key) {
          <button
            mat-menu-item
            type="button"
            data-testid="chat-target-option"
            [attr.data-key]="opt.key"
            [attr.aria-checked]="opt.key === selectedKey()"
            role="menuitemradio"
            (click)="selectTarget.emit(opt)"
          >
            <span class="flex min-w-64 items-center gap-2 text-xs">
              <span class="w-3 shrink-0 text-[var(--el-accent)]" aria-hidden="true">
                {{ opt.key === selectedKey() ? '✓' : '' }}
              </span>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate font-medium text-[var(--el-text)]">{{
                  opt.modelName ?? opt.label
                }}</span>
                @if (opt.sourceName) {
                  <span class="truncate text-[10px] text-[var(--el-text-muted)]">{{
                    opt.sourceName
                  }}</span>
                }
              </span>
              @if (opt.contextWindow) {
                <span
                  class="shrink-0 rounded border border-[var(--el-border)] px-1 font-mono text-[10px] text-[var(--el-text-muted)]"
                  [attr.title]="'CHAT.CONTEXT_WINDOW_HINT' | translate"
                  >{{ format(opt.contextWindow) }}</span
                >
              }
            </span>
          </button>
        }
      } @empty {
        <div class="max-w-64 px-3 py-2 text-xs text-[var(--el-text-muted)]">
          {{ (options().length > 0 ? 'CHAT.MODEL_NO_MATCH' : 'CHAT.NO_TARGETS') | translate }}
        </div>
      }
      <div class="my-1 border-t border-[var(--el-border)]"></div>
      <button
        mat-menu-item
        type="button"
        data-testid="chat-connect-models"
        (click)="connectModels.emit()"
      >
        <span class="text-xs text-[var(--el-accent)]">{{ 'CHAT.CONNECT_MODELS' | translate }}</span>
      </button>
    </mat-menu>
  `,
})
export class ModelPickerComponent {
  readonly options = input<ChatTargetOption[]>([]);
  readonly selectedKey = input('');
  /** Цель треда больше не подключена — чип подсвечен, отправка запрещена родителем. */
  readonly unavailable = input(false);
  readonly selectTarget = output<ChatTargetOption>();
  readonly connectModels = output();

  readonly selected = computed(() => this.options().find((o) => o.key === this.selectedKey()));
  readonly query = signal('');
  readonly chipLabel = computed(() => {
    const opt = this.selected();
    return opt ? (opt.modelName ?? opt.label) : '—';
  });
  readonly groups = computed(() => {
    const needle = this.query().trim().toLowerCase();
    const filtered = needle
      ? this.options().filter(
          (o) =>
            (o.modelName ?? '').toLowerCase().includes(needle) ||
            o.label.toLowerCase().includes(needle) ||
            (o.sourceName ?? '').toLowerCase().includes(needle),
        )
      : this.options();
    return GROUP_ORDER.map((key) => ({
      key,
      options: filtered.filter((o) => (o.group ?? 'cloud') === key),
    })).filter((g) => g.options.length > 0);
  });

  onSearch(event: Event): void {
    this.query.set((event.target as HTMLInputElement | null)?.value ?? '');
  }

  format(tokens: number): string {
    return formatContextWindow(tokens);
  }
}
