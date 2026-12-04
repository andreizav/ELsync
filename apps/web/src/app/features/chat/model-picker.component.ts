import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import { formatContextWindow, MODEL_TIER_ORDER, type ModelTier } from '@elsync/shared/console-core';
import { TranslatePipe } from '@ngx-translate/core';
import type { ChatTargetGroup, ChatTargetOption } from '../../core/connected-models.service';

const GROUP_ORDER: readonly ChatTargetGroup[] = ['local', 'cloud', 'cli'];

/** Порог, начиная с которого подразделы по умолчанию свёрнуты, а поиск и фильтр показаны. */
const COMPACT_THRESHOLD = 8;

/** Цвет значка класса модели (дизайн-токены). */
const TIER_COLOR: Record<ModelTier, string> = {
  flagship: 'var(--el-accent)',
  reasoning: 'var(--el-demo)',
  balanced: 'var(--el-text)',
  fast: 'var(--el-warning)',
  local: 'var(--el-success)',
};

/** Re-export: компактная запись окна контекста живёт в `@elsync/shared/console-core`. */
export { formatContextWindow };

export interface ModelPickerSection {
  key: string;
  label: string;
  options: ChatTargetOption[];
  /** Классы моделей подраздела — краткая сводка в свёрнутом заголовке. */
  tiers: ModelTier[];
}

export interface ModelPickerGroup {
  key: ChatTargetGroup;
  sections: ModelPickerSection[];
}

function tierRank(opt: ChatTargetOption): number {
  if (opt.isDefault) return -1;
  const tier = opt.profile?.tier;
  return tier ? MODEL_TIER_ORDER.indexOf(tier) : MODEL_TIER_ORDER.length;
}

/**
 * V3-11b: выбор модели в композере — чип с именем модели и меню: группы (локальные, облачные,
 * CLI) → сворачиваемые подразделы по источнику (провайдер / CLI-инструмент) → модели, отсортированные
 * от самых сильных к быстрым. У каждой модели — класс, относительная цена, окно контекста и
 * назначение («когда выбирать»). Сверху — поиск и фильтр по классу. Только реально подключённые
 * модели (`ConnectedModelsService`); внизу — переход к подключению провайдеров.
 */
@Component({
  selector: 'els-model-picker',
  imports: [MatMenuModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Хост — элемент flex-строки композера: без min-w-0 чип не сжимается на узком экране.
  host: { class: 'flex min-w-0 shrink' },
  template: `
    <button
      type="button"
      class="inline-flex w-32 min-w-12 shrink items-center justify-between gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
      [class.text-[var(--el-danger)]]="unavailable()"
      [matMenuTriggerFor]="menu"
      (menuOpened)="onOpened()"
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
      (closed)="onClosed()"
    >
      @if (compact()) {
        <div
          class="flex flex-col gap-1.5 border-b border-[var(--el-border)] px-2.5 pb-2 pt-1"
          (click)="$event.stopPropagation()"
        >
          <input
            type="search"
            class="els-input w-full"
            data-testid="model-picker-search"
            [placeholder]="'CHAT.MODEL_SEARCH' | translate"
            [value]="query()"
            (input)="onSearch($event)"
            (keydown)="$event.stopPropagation()"
          />
          <div class="flex flex-wrap gap-1" role="group" data-testid="model-tier-filter">
            <button
              type="button"
              class="els-tier-chip"
              [class.els-tier-chip--on]="tierFilter() === null"
              (click)="tierFilter.set(null)"
            >
              {{ 'CHAT.MODEL_TIER_ALL' | translate }}
            </button>
            @for (tier of availableTiers(); track tier) {
              <button
                type="button"
                class="els-tier-chip"
                [class.els-tier-chip--on]="tierFilter() === tier"
                [attr.data-tier]="tier"
                [attr.title]="'CHAT.MODEL_PURPOSE.' + tier | translate"
                (click)="toggleTier(tier)"
              >
                <span class="els-tier-dot" [style.background]="tierColor(tier)"></span>
                {{ 'CHAT.MODEL_TIER.' + tier | translate }}
              </button>
            }
          </div>
        </div>
      }

      @for (group of groups(); track group.key) {
        <div
          class="px-3 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--el-text-muted)]"
          (click)="$event.stopPropagation()"
        >
          {{ 'CHAT.MODEL_GROUP.' + group.key | translate }}
        </div>
        @for (section of group.sections; track section.key) {
          @let open = isOpen(section.key);
          <button
            mat-menu-item
            type="button"
            class="els-model-section"
            data-testid="model-picker-section"
            [attr.data-source]="section.key"
            [attr.aria-expanded]="open"
            (click)="toggleSection(section.key); $event.stopPropagation()"
          >
            <span class="flex w-full items-center gap-2 text-xs">
              <span
                class="w-3 shrink-0 text-[var(--el-text-muted)] transition-transform"
                [class.rotate-90]="open"
                aria-hidden="true"
                >▸</span
              >
              <span class="min-w-0 flex-1 truncate font-semibold text-[var(--el-text)]">{{
                section.label
              }}</span>
              @if (!open) {
                <span class="flex shrink-0 gap-0.5" aria-hidden="true">
                  @for (tier of section.tiers; track tier) {
                    <span class="els-tier-dot" [style.background]="tierColor(tier)"></span>
                  }
                </span>
              }
              <span
                class="shrink-0 rounded-full bg-[var(--el-bg-surface)] px-1.5 text-[10px] text-[var(--el-text-muted)]"
                >{{ section.options.length }}</span
              >
            </span>
          </button>
          @if (open) {
            @for (opt of section.options; track opt.key) {
              <button
                mat-menu-item
                type="button"
                class="els-model-option"
                data-testid="chat-target-option"
                [attr.data-key]="opt.key"
                [attr.data-tier]="opt.profile?.tier ?? 'default'"
                [attr.aria-checked]="opt.key === selectedKey()"
                role="menuitemradio"
                (click)="selectTarget.emit(opt)"
              >
                <span class="flex w-full items-start gap-2 text-xs">
                  <span class="mt-0.5 w-3 shrink-0 text-[var(--el-accent)]" aria-hidden="true">
                    {{ opt.key === selectedKey() ? '✓' : '' }}
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span class="flex min-w-0 items-center gap-1.5">
                      <span class="truncate font-medium text-[var(--el-text)]">{{
                        opt.modelName ?? opt.label
                      }}</span>
                      @if (opt.profile; as profile) {
                        <span
                          class="els-tier-badge"
                          [style.color]="tierColor(profile.tier)"
                          [style.border-color]="tierColor(profile.tier)"
                          >{{ 'CHAT.MODEL_TIER.' + profile.tier | translate }}</span
                        >
                      } @else if (opt.isDefault) {
                        <span class="els-tier-badge">{{
                          'CHAT.MODEL_TIER.default' | translate
                        }}</span>
                      }
                    </span>
                    <span class="text-[11px] leading-snug text-[var(--el-text-muted)]">{{
                      'CHAT.MODEL_PURPOSE.' + (opt.profile?.tier ?? 'default') | translate
                    }}</span>
                  </span>
                  <span class="flex shrink-0 flex-col items-end gap-0.5 pt-0.5">
                    @if (opt.profile; as profile) {
                      <span
                        class="font-mono text-[11px] tracking-tight"
                        data-testid="model-cost"
                        [attr.title]="'CHAT.MODEL_COST.' + profile.cost | translate"
                      >
                        @if (profile.cost === 0) {
                          <span class="text-[var(--el-success)]">{{
                            'CHAT.MODEL_COST_FREE' | translate
                          }}</span>
                        } @else {
                          <span class="text-[var(--el-text)]">{{ costOn(profile.cost) }}</span><span
                            class="text-[var(--el-text-muted)] opacity-40"
                            >{{ costOff(profile.cost) }}</span
                          >
                        }
                      </span>
                    }
                    @if (opt.contextWindow) {
                      <span
                        class="whitespace-nowrap font-mono text-[10px] text-[var(--el-text-muted)]"
                        data-testid="model-context"
                        [attr.title]="'CHAT.CONTEXT_WINDOW_HINT' | translate"
                        >{{
                          'CHAT.CONTEXT_TOKENS' | translate: { n: format(opt.contextWindow) }
                        }}</span
                      >
                    }
                  </span>
                </span>
              </button>
            }
          }
        }
      } @empty {
        <div class="max-w-64 px-3 py-2 text-xs text-[var(--el-text-muted)]">
          {{ (options().length > 0 ? 'CHAT.MODEL_NO_MATCH' : 'CHAT.NO_TARGETS') | translate }}
        </div>
      }
      <div
        class="mt-1 border-t border-[var(--el-border)] px-3 py-1.5 text-[10px] leading-snug text-[var(--el-text-muted)]"
        (click)="$event.stopPropagation()"
      >
        {{ 'CHAT.MODEL_LEGEND' | translate }}
      </div>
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
  readonly tierFilter = signal<ModelTier | null>(null);
  /** Раскрытые вручную подразделы (ключ источника). */
  private readonly expanded = signal<ReadonlySet<string>>(new Set());

  readonly chipLabel = computed(() => {
    const opt = this.selected();
    return opt ? (opt.modelName ?? opt.label) : '—';
  });

  readonly compact = computed(() => this.options().length >= COMPACT_THRESHOLD);

  readonly availableTiers = computed(() => {
    const present = new Set(this.options().flatMap((o) => (o.profile ? [o.profile.tier] : [])));
    return MODEL_TIER_ORDER.filter((t) => present.has(t));
  });

  /** Идёт поиск или фильтр по классу — все подразделы с совпадениями раскрыты. */
  private readonly filtering = computed(
    () => this.query().trim().length > 0 || this.tierFilter() !== null,
  );

  readonly groups = computed<ModelPickerGroup[]>(() => {
    const needle = this.query().trim().toLowerCase();
    const tier = this.tierFilter();
    const filtered = this.options().filter((o) => {
      if (tier && o.profile?.tier !== tier) return false;
      if (!needle) return true;
      return [o.modelName, o.label, o.sourceName, o.sourceLabel].some((s) =>
        (s ?? '').toLowerCase().includes(needle),
      );
    });
    return GROUP_ORDER.map((key) => {
      const sections = new Map<string, ModelPickerSection>();
      for (const opt of filtered) {
        if ((opt.group ?? 'cloud') !== key) continue;
        const sourceKey = opt.sourceKey ?? opt.sourceName ?? key;
        let section = sections.get(sourceKey);
        if (!section) {
          section = {
            key: sourceKey,
            label: opt.sourceLabel ?? opt.sourceName ?? sourceKey,
            options: [],
            tiers: [],
          };
          sections.set(sourceKey, section);
        }
        section.options.push(opt);
      }
      for (const section of sections.values()) {
        section.options = section.options
          .map((opt, index) => ({ opt, index }))
          .sort((a, b) => tierRank(a.opt) - tierRank(b.opt) || a.index - b.index)
          .map(({ opt }) => opt);
        const present = new Set(
          section.options.flatMap((o) => (o.profile ? [o.profile.tier] : [])),
        );
        section.tiers = MODEL_TIER_ORDER.filter((t) => present.has(t));
      }
      return { key, sections: [...sections.values()] };
    }).filter((g) => g.sections.length > 0);
  });

  isOpen(sectionKey: string): boolean {
    return !this.compact() || this.filtering() || this.expanded().has(sectionKey);
  }

  toggleSection(sectionKey: string): void {
    if (!this.compact() || this.filtering()) return;
    const next = new Set(this.expanded());
    if (next.has(sectionKey)) next.delete(sectionKey);
    else next.add(sectionKey);
    this.expanded.set(next);
  }

  toggleTier(tier: ModelTier): void {
    this.tierFilter.set(this.tierFilter() === tier ? null : tier);
  }

  /** При открытии раскрыт подраздел выбранной модели. */
  onOpened(): void {
    const sel = this.selected();
    const key = sel ? (sel.sourceKey ?? sel.sourceName) : undefined;
    this.expanded.set(new Set(key ? [key] : []));
  }

  onClosed(): void {
    this.query.set('');
    this.tierFilter.set(null);
  }

  onSearch(event: Event): void {
    this.query.set((event.target as HTMLInputElement | null)?.value ?? '');
  }

  tierColor(tier: ModelTier): string {
    return TIER_COLOR[tier];
  }

  costOn(cost: number): string {
    return '$'.repeat(cost);
  }

  costOff(cost: number): string {
    return '$'.repeat(Math.max(0, 3 - cost));
  }

  format(tokens: number): string {
    return formatContextWindow(tokens);
  }
}
