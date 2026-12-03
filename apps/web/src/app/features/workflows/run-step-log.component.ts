import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type {
  ExecutionSnapshotView,
  RunStatus,
  RunStepView,
  StepStatus,
  WorkflowGraph,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ExecutionDataViewerComponent } from '../../shared/execution-data-viewer/execution-data-viewer.component';
import { ApiService } from '../../core/api.service';
import { PhoneConsoleService } from '../../core/phone-console.service';
import { apiErrorMessage } from '../../core/api-error';
import { RealtimeService } from '../../core/realtime.service';

/** Размер страницы шагов (сервер допускает до 500). */
export const STEP_LOG_PAGE_SIZE = 200;
const MAX_STEPS_PER_REQUEST = 500;
/** Пачка `workflow.run.step.updated` за это время → одно перечитывание журнала. */
const REFRESH_DEBOUNCE_MS = 600;

type SnapshotSide = 'input' | 'output';

type SnapshotState =
  | { state: 'loading' }
  | { state: 'ready'; view: ExecutionSnapshotView }
  | { state: 'error'; message: string };

interface ItemGroup {
  itemKey: string;
  label: string;
  status: StepStatus;
  steps: RunStepView[];
}

/** Итоговый статус item по его шагам: ошибка важнее ожидания, ожидание — важнее успеха. */
const STATUS_WEIGHT: Record<StepStatus, number> = {
  FAILED: 5,
  AWAITING_CONFIRM: 4,
  RUNNING: 3,
  PENDING: 2,
  SKIPPED: 1,
  SUCCEEDED: 0,
};

function summarize(steps: readonly RunStepView[]): StepStatus {
  let worst: StepStatus = 'SUCCEEDED';
  for (const step of steps) {
    if (STATUS_WEIGHT[step.status] > STATUS_WEIGHT[worst]) worst = step.status;
  }
  return worst;
}

export function groupStepsByItem(steps: readonly RunStepView[]): ItemGroup[] {
  const groups = new Map<string, ItemGroup>();
  for (const step of steps) {
    let group = groups.get(step.itemKey);
    if (!group) {
      group = { itemKey: step.itemKey, label: step.itemLabel, status: 'SUCCEEDED', steps: [] };
      groups.set(step.itemKey, group);
    }
    group.steps.push(step);
  }
  for (const group of groups.values()) group.status = summarize(group.steps);
  return [...groups.values()];
}

/**
 * Журнал шагов запуска (Этап 2 и рабочая область): items → шаги со статусом, попыткой,
 * длительностью, ошибкой и снапшотами входа/выхода (`GET /runs/:id/snapshots/:snapshotId`).
 */
@Component({
  selector: 'els-run-step-log',
  imports: [ExecutionDataViewerComponent, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="flex max-h-80 flex-col border-t border-[var(--el-border)] bg-[var(--el-bg-surface)] text-xs"
      data-testid="run-step-log"
      [attr.aria-label]="'RUN_LOG.TITLE' | translate"
    >
      <header class="flex items-center gap-3 border-b border-[var(--el-border)] px-4 py-1.5">
        <h2 class="font-semibold text-[var(--el-text)]">{{ 'RUN_LOG.TITLE' | translate }}</h2>
        <span class="text-[var(--el-text-muted)]">
          {{ 'RUN_LOG.COUNTS' | translate: { items: groups().length, steps: steps().length } }}
        </span>
        <label class="ml-auto flex items-center gap-1 text-[var(--el-text-muted)]">
          <input
            type="checkbox"
            data-testid="run-log-only-failed"
            [checked]="onlyFailed()"
            (change)="toggleOnlyFailed()"
          />
          {{ 'RUN_LOG.ONLY_FAILED' | translate }}
        </label>
        <button type="button" class="els-btn" [disabled]="loading()" (click)="reload()">
          {{ 'RUN_LOG.REFRESH' | translate }}
        </button>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        @if (loadError(); as message) {
          <p class="text-[var(--el-danger)]" role="alert">{{ message }}</p>
        }
        @for (group of groups(); track group.itemKey) {
          <details
            class="border-b border-[var(--el-border)] py-1"
            data-testid="run-log-item"
            [attr.data-item-key]="group.itemKey"
            [open]="group.status === 'FAILED' || group.status === 'AWAITING_CONFIRM'"
          >
            <summary class="flex cursor-pointer items-center gap-2">
              <span class="min-w-0 flex-1 truncate font-mono text-[var(--el-text)]">
                {{ group.label || group.itemKey }}
              </span>
              <span class="rounded px-1.5 py-0.5 text-[11px]" [class]="statusClass(group.status)">
                {{ 'STEP_STATUS.' + group.status | translate }}
              </span>
            </summary>

            <ol class="mt-1 flex flex-col gap-1 pl-3">
              @for (step of group.steps; track step.id) {
                <li data-testid="run-log-step" [attr.data-step-id]="step.id">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-[var(--el-text)]">{{ nodeLabel(step.nodeId) }}</span>
                    <span
                      class="rounded px-1.5 py-0.5 text-[11px]"
                      [class]="statusClass(step.status)"
                    >
                      {{ 'STEP_STATUS.' + step.status | translate }}
                    </span>
                    @if (step.attempt > 1) {
                      <span class="text-[var(--el-text-muted)]">
                        {{ 'RUN_LOG.ATTEMPT' | translate: { n: step.attempt } }}
                      </span>
                    }
                    @if (step.durationMs !== null) {
                      <span class="font-mono text-[var(--el-text-muted)]">
                        {{ formatDuration(step.durationMs) }}
                      </span>
                    }
                    <span class="ml-auto flex gap-1">
                      @if (step.inputSnapshotId) {
                        <button
                          type="button"
                          class="els-btn"
                          data-testid="run-log-input"
                          [attr.aria-pressed]="isOpen(step.id, 'input')"
                          (click)="toggleSnapshot(step, 'input')"
                        >
                          {{ 'RUN_LOG.INPUT' | translate }}
                        </button>
                      }
                      @if (step.outputSnapshotId) {
                        <button
                          type="button"
                          class="els-btn"
                          data-testid="run-log-output"
                          [attr.aria-pressed]="isOpen(step.id, 'output')"
                          (click)="toggleSnapshot(step, 'output')"
                        >
                          {{ 'RUN_LOG.OUTPUT' | translate }}
                        </button>
                      }
                    </span>
                  </div>

                  @if (step.error; as error) {
                    <p class="mt-0.5 font-mono text-[var(--el-danger)]" data-testid="run-log-error">
                      {{ error.code }}: {{ error.message }}
                    </p>
                  }

                  @for (side of openSides(step.id); track side) {
                    @let snapshotId =
                      side === 'input' ? step.inputSnapshotId : step.outputSnapshotId;
                    @if (snapshotId) {
                      <div
                        class="mt-1 rounded border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2"
                        data-testid="run-log-snapshot"
                        [attr.data-side]="side"
                      >
                        <div
                          class="mb-1 flex items-center justify-between font-semibold text-[var(--el-text-muted)]"
                        >
                          {{ (side === 'input' ? 'RUN_LOG.INPUT' : 'RUN_LOG.OUTPUT') | translate }}
                          <button
                            type="button"
                            class="font-normal text-[var(--el-accent)] hover:underline"
                            data-testid="run-log-open-in-phone"
                            (click)="openInPhone(step.nodeId, side, snapshotId)"
                          >
                            {{ 'PHONE.OPEN_IN_PHONE' | translate }}
                          </button>
                        </div>
                        @switch (snapshotState(snapshotId)?.state) {
                          @case ('ready') {
                            @let view = snapshotView(snapshotId)!;
                            <div
                              class="mb-1 flex flex-wrap items-center gap-1 text-[var(--el-text-muted)]"
                              data-testid="run-log-ports"
                            >
                              @for (port of portEntries(view); track port.name) {
                                <span
                                  class="rounded border border-[var(--el-border)] px-1 font-mono"
                                  [attr.data-port]="port.name"
                                >
                                  {{
                                    'RUN_LOG.PORT'
                                      | translate: { port: port.name, count: port.count }
                                  }}
                                </span>
                              }
                              @if (view.legacy) {
                                <span
                                  class="rounded bg-[var(--el-bg-surface)] px-1"
                                  data-testid="run-log-legacy"
                                  [title]="'RUN_LOG.LEGACY_HINT' | translate"
                                >
                                  {{ 'RUN_LOG.LEGACY' | translate }}
                                </span>
                              }
                            </div>
                            @if (view.truncated) {
                              <p class="mb-1 text-[var(--el-demo)]" data-testid="run-log-truncated">
                                {{
                                  'RUN_LOG.TRUNCATED'
                                    | translate: { size: formatBytes(view.itemsBytes) }
                                }}
                              </p>
                            }
                            <els-execution-data-viewer [items]="view.items" />
                          }
                          @case ('error') {
                            <p class="text-[var(--el-danger)]" role="alert">
                              {{ snapshotError(snapshotId) }}
                            </p>
                          }
                          @default {
                            <p class="text-[var(--el-text-muted)]">
                              {{ 'COMMON.LOADING' | translate }}
                            </p>
                          }
                        }
                      </div>
                    }
                  }
                </li>
              }
            </ol>
          </details>
        } @empty {
          @if (!loading()) {
            <p class="text-[var(--el-text-muted)]" data-testid="run-log-empty">
              {{ (onlyFailed() ? 'RUN_LOG.EMPTY_FAILED' : 'RUN_LOG.EMPTY') | translate }}
            </p>
          }
        }
        @if (hasMore()) {
          <button
            type="button"
            class="els-btn mt-2"
            data-testid="run-log-more"
            [disabled]="loading()"
            (click)="loadMore()"
          >
            {{ 'RUN_LOG.LOAD_MORE' | translate }}
          </button>
        }
      </div>
    </section>
  `,
})
export class RunStepLogComponent {
  readonly runId = input.required<string>();
  readonly graph = input.required<WorkflowGraph>();
  /** Статус запуска: смена (в т.ч. финал) перечитывает журнал. */
  readonly runStatus = input<RunStatus | null>(null);

  private readonly api = inject(ApiService);
  private readonly phone = inject(PhoneConsoleService);
  private readonly realtime = inject(RealtimeService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly steps = signal<RunStepView[]>([]);
  readonly loading = signal(false);
  readonly hasMore = signal(false);
  readonly onlyFailed = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly groups = computed(() => groupStepsByItem(this.steps()));

  /** V3-11a: снапшот шага — вкладкой данных в пульте-«телефоне». */
  openInPhone(nodeId: string, side: SnapshotSide, snapshotId: string): void {
    const sideLabel = this.translate.instant(side === 'input' ? 'RUN_LOG.INPUT' : 'RUN_LOG.OUTPUT');
    this.phone.openScreen({
      kind: 'data',
      title: `${this.nodeLabel(nodeId)} · ${sideLabel}`.slice(0, 120),
      source: { type: 'run_snapshot', workflowRunId: this.runId(), snapshotId },
    });
  }

  private readonly openSnapshots = signal<ReadonlySet<string>>(new Set());
  private readonly snapshots = signal<ReadonlyMap<string, SnapshotState>>(new Map());
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** Номер запроса: ответ устаревшего (другой runId/фильтр) отбрасывается. */
  private requestSeq = 0;

  constructor() {
    effect(() => {
      this.runId();
      untracked(() => {
        this.steps.set([]);
        this.openSnapshots.set(new Set());
        this.snapshots.set(new Map());
        void this.fetch(STEP_LOG_PAGE_SIZE);
      });
    });

    let previousStatus: RunStatus | null = null;
    effect(() => {
      const status = this.runStatus();
      if (status !== previousStatus && previousStatus !== null) {
        untracked(() => this.scheduleRefresh());
      }
      previousStatus = status;
    });

    this.realtime
      .on('workflow.run.step.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.workflowRunId === this.runId()) this.scheduleRefresh();
      });

    this.destroyRef.onDestroy(() => {
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
    });
  }

  reload(): void {
    void this.fetch(Math.max(STEP_LOG_PAGE_SIZE, this.steps().length));
  }

  loadMore(): void {
    void this.fetch(this.steps().length + STEP_LOG_PAGE_SIZE);
  }

  toggleOnlyFailed(): void {
    this.onlyFailed.update((v) => !v);
    this.steps.set([]);
    void this.fetch(STEP_LOG_PAGE_SIZE);
  }

  nodeLabel(nodeId: string): string {
    return this.graph().nodes.find((n) => n.id === nodeId)?.label ?? nodeId;
  }

  isOpen(stepId: string, side: SnapshotSide): boolean {
    return this.openSnapshots().has(`${stepId}:${side}`);
  }

  openSides(stepId: string): SnapshotSide[] {
    return (['input', 'output'] as const).filter((side) => this.isOpen(stepId, side));
  }

  toggleSnapshot(step: RunStepView, side: SnapshotSide): void {
    const key = `${step.id}:${side}`;
    const next = new Set(this.openSnapshots());
    if (next.has(key)) {
      next.delete(key);
      this.openSnapshots.set(next);
      return;
    }
    next.add(key);
    this.openSnapshots.set(next);
    const snapshotId = side === 'input' ? step.inputSnapshotId : step.outputSnapshotId;
    if (snapshotId && this.snapshots().get(snapshotId)?.state !== 'ready') {
      void this.loadSnapshot(snapshotId);
    }
  }

  snapshotState(snapshotId: string): SnapshotState | undefined {
    return this.snapshots().get(snapshotId);
  }

  snapshotView(snapshotId: string): ExecutionSnapshotView | null {
    const state = this.snapshots().get(snapshotId);
    return state?.state === 'ready' ? state.view : null;
  }

  snapshotError(snapshotId: string): string {
    const state = this.snapshots().get(snapshotId);
    return state?.state === 'error' ? state.message : '';
  }

  /** Порты снапшота с числом items (`main` первым, как в `items`). */
  portEntries(view: ExecutionSnapshotView): { name: string; count: number }[] {
    const ports = view.ports ?? { main: view.items.length };
    return Object.entries(ports)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) =>
        a.name === 'main' ? -1 : b.name === 'main' ? 1 : a.name.localeCompare(b.name),
      );
  }

  formatDuration(ms: number): string {
    return ms < 1000
      ? this.translate.instant('RUN_LOG.DURATION_MS', { ms })
      : this.translate.instant('RUN_LOG.DURATION_S', { s: (ms / 1000).toFixed(1) });
  }

  formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  statusClass(status: StepStatus): string {
    switch (status) {
      case 'FAILED':
        return 'border border-[var(--el-danger)] text-[var(--el-danger)]';
      case 'AWAITING_CONFIRM':
      case 'RUNNING':
        return 'border border-[var(--el-demo)] text-[var(--el-demo)]';
      case 'SUCCEEDED':
        return 'border border-[var(--el-success)] text-[var(--el-success)]';
      default:
        return 'border border-[var(--el-border)] text-[var(--el-text-muted)]';
    }
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.reload();
    }, REFRESH_DEBOUNCE_MS);
  }

  /** Перечитывает первые `count` шагов (страницами по 500), чтобы журнал не «прыгал». */
  private async fetch(count: number): Promise<void> {
    const seq = ++this.requestSeq;
    const runId = this.runId();
    const status = this.onlyFailed() ? 'FAILED' : undefined;
    this.loading.set(true);
    try {
      const collected: RunStepView[] = [];
      let lastPageFull = true;
      while (collected.length < count && lastPageFull) {
        const limit = Math.min(MAX_STEPS_PER_REQUEST, count - collected.length);
        const page = await this.api.listRunSteps(runId, {
          limit,
          offset: collected.length,
          ...(status && { status }),
        });
        collected.push(...page);
        lastPageFull = page.length === limit;
      }
      if (seq !== this.requestSeq) return;
      this.steps.set(collected);
      this.hasMore.set(lastPageFull && collected.length > 0);
      this.loadError.set(null);
    } catch (error) {
      if (seq !== this.requestSeq) return;
      this.loadError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      if (seq === this.requestSeq) this.loading.set(false);
    }
  }

  private async loadSnapshot(snapshotId: string): Promise<void> {
    const runId = this.runId();
    this.setSnapshot(snapshotId, { state: 'loading' });
    try {
      const view = await this.api.getRunSnapshot(runId, snapshotId);
      if (runId !== this.runId()) return;
      this.setSnapshot(snapshotId, { state: 'ready', view });
    } catch (error) {
      if (runId !== this.runId()) return;
      this.setSnapshot(snapshotId, {
        state: 'error',
        message: apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
      });
    }
  }

  private setSnapshot(snapshotId: string, state: SnapshotState): void {
    const next = new Map(this.snapshots());
    next.set(snapshotId, state);
    this.snapshots.set(next);
  }
}
