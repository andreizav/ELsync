import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { ConnectedModelsService } from '../../core/connected-models.service';
import { PhoneConsoleService } from '../../core/phone-console.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { WorkflowChatCardComponent } from '../command-chat/cards/workflow-chat-card.component';
import { ConsoleAttentionComponent } from '../command-chat/console-attention.component';
import { WorkflowGraphDrawerComponent } from '../command-chat/workflow-graph-drawer.component';

/** Сколько карточек сценариев показывает обзор (остальные — в разделе «Сценарии»). */
const OVERVIEW_WORKFLOWS = 6;

interface StatTile {
  labelKey: string;
  value: number;
  link: string;
  query?: Record<string, string>;
  testId: string;
  alert?: boolean;
}

/**
 * Обзор — главный экран `/` (V3-11a). Чат переехал в пульт-«телефон» справа и здесь общий
 * (контекст PROJECT); сам экран — сводка: что требует внимания, счётчики и сценарии.
 * Холст сценария открывается вторичным split-view (V3-10).
 */
@Component({
  selector: 'els-overview-page',
  imports: [
    RouterLink,
    TranslatePipe,
    WorkflowChatCardComponent,
    ConsoleAttentionComponent,
    WorkflowGraphDrawerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex h-full bg-[var(--el-bg-canvas)] text-[var(--el-text)]"
      data-testid="overview-page"
    >
      <div class="min-w-0 flex-1 overflow-y-auto">
        <div class="mx-auto flex max-w-4xl flex-col gap-8 px-6 py-8">
          <header class="flex flex-col gap-1">
            <h1 class="text-xl font-semibold">{{ 'OVERVIEW.TITLE' | translate }}</h1>
            <p class="text-xs text-[var(--el-text-muted)]">{{ 'OVERVIEW.SUBTITLE' | translate }}</p>
          </header>

          <dl class="grid grid-cols-2 gap-3 sm:grid-cols-4">
            @for (tile of tiles(); track tile.testId) {
              <a
                [routerLink]="tile.link"
                [queryParams]="tile.query"
                class="flex flex-col gap-1 rounded-2xl bg-[var(--el-bg-surface)] px-4 py-3 no-underline hover:bg-[var(--el-bg-overlay)]"
                [attr.data-testid]="tile.testId"
              >
                <dt class="text-[11px] text-[var(--el-text-muted)]">
                  {{ tile.labelKey | translate }}
                </dt>
                <dd
                  class="text-2xl font-semibold tabular-nums"
                  [class.text-[var(--el-danger)]]="tile.alert && tile.value > 0"
                  [class.text-[var(--el-text)]]="!tile.alert || tile.value === 0"
                >
                  {{ tile.value }}
                </dd>
              </a>
            }
          </dl>

          <els-console-attention />

          <section class="flex flex-col gap-3">
            <div class="flex items-baseline justify-between">
              <h2 class="text-sm font-semibold">{{ 'OVERVIEW.WORKFLOWS' | translate }}</h2>
              <a routerLink="/workflows" class="text-xs text-[var(--el-accent)] no-underline">
                {{ 'OVERVIEW.ALL_WORKFLOWS' | translate }}
              </a>
            </div>
            @for (w of workflows(); track w.id) {
              <els-workflow-chat-card
                [workflowId]="w.id"
                (showGraph)="graphWorkflowId.set($event)"
              />
            } @empty {
              <p class="text-xs text-[var(--el-text-muted)]" data-testid="overview-no-workflows">
                {{ 'OVERVIEW.NO_WORKFLOWS' | translate }}
              </p>
            }
          </section>

          <button
            type="button"
            class="self-start text-xs text-[var(--el-accent)] xl:hidden"
            data-testid="overview-open-phone"
            (click)="phone.showChat()"
          >
            {{ 'OVERVIEW.OPEN_CHAT' | translate }}
          </button>
        </div>
      </div>

      <!-- Вторичный холст (V3-10): @foblex/flow грузится лениво только при открытии графа. -->
      @defer (when graphWorkflowId()) {
        @if (graphWorkflowId(); as graphId) {
          <div
            class="fixed inset-0 z-40 md:static md:z-auto md:w-1/2 md:shrink-0 md:border-l md:border-[var(--el-border)]"
            data-testid="console-graph-pane"
          >
            <els-workflow-graph-drawer
              [workflowId]="graphId"
              (closed)="graphWorkflowId.set(null)"
            />
          </div>
        }
      }
    </section>
  `,
})
export class OverviewPageComponent {
  readonly store = inject(ShellStoreService);
  readonly phone = inject(PhoneConsoleService);
  private readonly models = inject(ConnectedModelsService);

  /** Сценарий во вторичном холсте справа; `null` — граф закрыт. */
  readonly graphWorkflowId = signal<string | null>(null);
  readonly workflows = computed(() => this.store.workflowOptions().slice(0, OVERVIEW_WORKFLOWS));

  readonly tiles = computed<StatTile[]>(() => [
    {
      labelKey: 'OVERVIEW.STAT_WORKFLOWS',
      value: this.store.workflowOptions().length,
      link: '/workflows',
      testId: 'overview-stat-workflows',
    },
    {
      labelKey: 'OVERVIEW.STAT_ALERTS',
      value: this.store.openAlertsCount(),
      link: '/alerts',
      testId: 'overview-stat-alerts',
      alert: true,
    },
    {
      labelKey: 'OVERVIEW.STAT_DEVICES',
      value: this.store.devicesCount(),
      link: '/devices',
      testId: 'overview-stat-devices',
    },
    {
      labelKey: 'OVERVIEW.STAT_MODELS',
      value: this.models.count(),
      link: '/settings',
      query: { tab: 'providers' },
      testId: 'overview-stat-models',
    },
  ]);

  constructor() {
    void this.models.ensureLoaded();
  }
}
