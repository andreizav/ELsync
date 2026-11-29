import { JsonPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import type {
  FolderTreeNode,
  GraphNode,
  RealtimeRoom,
  RoutineGraph,
  RunProgress,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { map } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { RoutineCanvasComponent } from './routine-canvas.component';
import { RoutineJobPanelComponent } from './routine-job-panel.component';

function findFirstRoutineId(nodes: FolderTreeNode[]): string | null {
  for (const folder of nodes) {
    const first = folder.routines[0];
    if (first) return first.id;
    const nested = findFirstRoutineId(folder.children);
    if (nested) return nested;
  }
  return null;
}

/** Экран рабочей области рутины: заголовок, запуск, холст графа и инспектор узла (§14.2). */
@Component({
  selector: 'els-routine-workspace',
  imports: [JsonPipe, FormsModule, TranslatePipe, RoutineCanvasComponent, RoutineJobPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="flex h-full flex-col bg-[var(--el-bg-canvas)] text-[var(--el-text)]">
      @if (detail(); as current) {
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--el-border)] bg-[var(--el-bg-surface)] px-4 py-2.5"
        >
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <h1 class="truncate text-sm font-semibold text-[var(--el-text)]">
              {{ current.routine.name }}
            </h1>
            <span
              class="rounded px-2 py-0.5 text-[11px] font-semibold"
              [class]="routineStatusClass(current.routine.status)"
              data-testid="workspace-routine-status"
            >
              {{ 'STATUS.' + current.routine.status | translate }}
            </span>
            @if (activeVersion()?.gitBranch; as branch) {
              <span class="font-mono text-xs text-[var(--el-text-muted)]">
                {{ 'CANVAS.BRANCH_LABEL' | translate: { branch } }}
              </span>
            }
            @if (current.routine.status === 'PUBLISHED') {
              <span class="text-xs text-[var(--el-text-muted)]">
                {{ 'CANVAS.READONLY_NOTICE' | translate }}
              </span>
            }
          </div>

          <div class="flex items-center gap-2">
            @if (current.routine.status === 'PUBLISHED' && !current.routine.worktreeJobId) {
              @if (editing()) {
                <form class="flex items-center gap-1" (ngSubmit)="startEdit()">
                  <input
                    name="editPrompt"
                    data-testid="edit-routine-prompt"
                    class="els-input w-64"
                    [placeholder]="'WIZARD.EDIT_PROMPT' | translate"
                    [(ngModel)]="editPrompt"
                  />
                  <button type="submit" class="els-btn-primary" [disabled]="!editPrompt.trim()">
                    {{ 'WIZARD.EDIT_START' | translate }}
                  </button>
                </form>
              } @else {
                <button
                  type="button"
                  class="els-btn"
                  data-testid="edit-routine"
                  (click)="editing.set(true)"
                >
                  {{ 'WIZARD.EDIT_ROUTINE' | translate }}
                </button>
              }
            }
            <button
              type="button"
              class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
              [disabled]="startingRun() || current.routine.status === 'ARCHIVED'"
              (click)="startRun()"
            >
              ▶
              {{
                (current.routine.status === 'DEMO' ? 'CANVAS.RUN_DEMO_BUTTON' : 'CANVAS.RUN_BUTTON')
                  | translate
              }}
            </button>
          </div>
        </div>

        <div class="relative flex flex-1 min-h-0 overflow-hidden">
          <div class="relative flex-1 min-w-0">
            <els-routine-canvas
              [graph]="activeGraph()"
              [runProgress]="runProgress()"
              [elements]="store.elements()"
              [selectedNodeId]="selectedNodeId()"
              (nodeSelected)="selectedNodeId.set($event)"
              (nodesMoved)="onNodesMoved($event)"
            />
          </div>

          @if (selectedNode(); as node) {
            <aside
              [attr.aria-label]="'CANVAS.INSPECTOR_TITLE' | translate"
              class="w-80 shrink-0 overflow-y-auto border-l border-[var(--el-border)] bg-[var(--el-bg-surface)] p-4 text-xs"
            >
              <div
                class="flex items-center justify-between gap-2 border-b border-[var(--el-border)] pb-2"
              >
                <h2 class="text-sm font-semibold text-[var(--el-text)]">
                  {{ 'CANVAS.INSPECTOR_TITLE' | translate }}
                </h2>
                <button
                  type="button"
                  class="rounded px-2 py-1 text-xs text-[var(--el-text-muted)] hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)]"
                  [attr.aria-label]="'CANVAS.INSPECTOR_CLOSE' | translate"
                  (click)="selectedNodeId.set(null)"
                >
                  ✕
                </button>
              </div>

              <dl class="mt-3 flex flex-col gap-2">
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_ELEMENT' | translate }}
                  </dt>
                  <dd class="font-mono text-[var(--el-text)]">{{ node.elementKey }}</dd>
                </div>
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_VERSION' | translate }}
                  </dt>
                  <dd class="font-mono text-[var(--el-text)]">{{ node.elementVersion }}</dd>
                </div>
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_STATUS' | translate }}
                  </dt>
                  <dd class="text-[var(--el-text)]">{{ 'STATUS.' + node.status | translate }}</dd>
                </div>
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_CONTEXT_MODE' | translate }}
                  </dt>
                  <dd class="font-mono text-[var(--el-text)]">{{ node.contextMode }}</dd>
                </div>
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_CONFIG' | translate }}
                  </dt>
                  <dd class="mt-1">
                    <pre
                      role="region"
                      [attr.aria-label]="'CANVAS.INSPECTOR_CONFIG' | translate"
                      tabindex="0"
                      class="max-h-48 overflow-auto rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2 font-mono text-[11px] text-[var(--el-text)]"
                    ><code>{{ node.config | json }}</code></pre>
                  </dd>
                </div>
              </dl>
            </aside>
          }

          @if (current.routine.worktreeJobId; as jobId) {
            <els-routine-job-panel
              [jobId]="jobId"
              [routineId]="current.routine.id"
              [graph]="activeGraph()"
              [routineStatus]="current.routine.status"
              [selectedNode]="selectedNode()"
            />
          }
        </div>

        @if (runProgress(); as progress) {
          <div
            class="flex items-center gap-3 border-t border-[var(--el-border)] bg-[var(--el-bg-surface)] px-4 py-2 text-xs"
            data-testid="run-progress-bar"
          >
            <span class="rounded border border-[var(--el-border)] px-2 py-0.5 text-[11px]">
              {{ 'RUN_STATUS.' + progress.status | translate }}
            </span>
            <span class="font-mono text-[var(--el-text)]">
              @if (progress.itemsTotal !== null) {
                {{
                  'CANVAS.PROGRESS_LABEL'
                    | translate: { done: progress.itemsDone, total: progress.itemsTotal }
                }}
              } @else {
                {{ 'CANVAS.PROGRESS_UNKNOWN_TOTAL' | translate: { done: progress.itemsDone } }}
              }
            </span>
            @if (progress.itemsTotal !== null && progress.itemsTotal > 0) {
              <progress
                class="h-2 flex-1"
                [value]="progress.itemsDone"
                [max]="progress.itemsTotal"
                [attr.aria-label]="
                  'CANVAS.PROGRESS_LABEL'
                    | translate: { done: progress.itemsDone, total: progress.itemsTotal }
                "
              ></progress>
            }
          </div>
        }
      } @else {
        <div class="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <h1 class="text-base font-semibold text-[var(--el-text)]">
            {{ 'CANVAS.EMPTY_TITLE' | translate }}
          </h1>
          <p class="max-w-md text-xs text-[var(--el-text-muted)]">
            {{ 'CANVAS.EMPTY_HINT' | translate }}
          </p>
        </div>
      }
    </section>
  `,
})
export class RoutineWorkspaceComponent {
  readonly store = inject(ShellStoreService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly routeRoutineId = toSignal(
    this.route.paramMap.pipe(map((params) => params.get('id'))),
    { initialValue: null },
  );

  readonly selectedNodeId = signal<string | null>(null);
  readonly runProgress = signal<RunProgress | null>(null);
  readonly startingRun = signal(false);

  readonly detail = this.store.activeRoutineDetail;
  readonly activeVersion = computed(() => {
    const d = this.detail();
    if (!d) return null;
    if (d.routine.status === 'PUBLISHED' && d.publishedVersion) {
      return d.publishedVersion;
    }
    return d.draftVersion ?? d.publishedVersion;
  });

  readonly activeGraph = computed<RoutineGraph>(
    () =>
      this.activeVersion()?.graph ?? {
        schemaVersion: 1,
        nodes: [],
        edges: [],
        triggers: [],
      },
  );

  readonly selectedNode = computed<GraphNode | null>(() => {
    const id = this.selectedNodeId();
    if (!id) return null;
    return this.activeGraph().nodes.find((n) => n.id === id) ?? null;
  });

  private activeRunId: string | null = null;
  private releaseRunRoom: (() => void) | null = null;

  constructor() {
    effect(() => {
      const id = this.routeRoutineId();
      if (id) return;
      const firstId = findFirstRoutineId(this.store.folders());
      if (firstId) {
        void this.router.navigate(['/routines', firstId], { replaceUrl: true });
      } else {
        this.store.activeRoutineId.set(null);
        this.store.activeRoutineDetail.set(null);
      }
    });

    effect((onCleanup) => {
      const id = this.routeRoutineId();
      this.selectedNodeId.set(null);
      this.runProgress.set(null);
      this.releaseRunRoom?.();
      this.releaseRunRoom = null;
      this.activeRunId = null;

      if (!id) return;

      void this.loadRoutineAndRun(id);
      const releaseRoutine = this.realtime.joinRoom(`routine:${id}` as RealtimeRoom);
      onCleanup(() => {
        releaseRoutine();
        this.releaseRunRoom?.();
        this.releaseRunRoom = null;
      });
    });

    this.realtime
      .on('run.progress')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((progress) => {
        const currentGraph = this.activeGraph();
        const matchesNode = currentGraph.nodes.some((n) => progress.perNode[n.id] !== undefined);
        if (this.activeRunId === null || this.activeRunId === progress.runId || matchesNode) {
          this.activeRunId = progress.runId;
          this.runProgress.set(progress);
        }
      });

    this.realtime
      .on('run.started')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.routineId !== this.routeRoutineId()) return;
        this.subscribeRunRoom(ev.runId);
      });

    this.realtime
      .on('routine.graph.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.routineId === this.routeRoutineId()) {
          void this.store.loadRoutine(ev.routineId);
        }
      });
  }

  readonly editing = signal(false);
  editPrompt = '';

  /** Правка опубликованной рутины: новый worktree и `EDIT_ROUTINE`, мастер сразу на Этапе 2. */
  async startEdit(): Promise<void> {
    const current = this.detail();
    const text = this.editPrompt.trim();
    if (!current || !text) return;
    try {
      await this.api.createAgentJob({
        kind: 'EDIT_ROUTINE',
        text,
        inputMode: 'text',
        routineId: current.routine.id,
        model: { agent: 'claude_cli' },
      });
      this.editing.set(false);
      this.editPrompt = '';
      await this.store.loadRoutine(current.routine.id);
    } catch (error) {
      this.store.notify(
        error instanceof Error ? error.message : this.translate.instant('COMMON.ERROR_GENERIC'),
        'error',
      );
    }
  }

  async startRun(): Promise<void> {
    const current = this.detail();
    if (!current || this.startingRun()) return;
    this.startingRun.set(true);
    try {
      const run = await this.api.startRun(current.routine.id);
      this.subscribeRunRoom(run.id);
      this.runProgress.set({
        runId: run.id,
        status: run.status,
        itemsTotal: run.itemsTotal,
        itemsDone: run.itemsDone,
        itemsFailed: run.itemsFailed,
        perNode: {},
      });
    } catch (error) {
      this.store.notify(
        error instanceof Error ? error.message : this.translate.instant('COMMON.ERROR_GENERIC'),
        'error',
      );
    } finally {
      this.startingRun.set(false);
    }
  }

  async onNodesMoved(
    moves: Array<{ id: string; position: { x: number; y: number } }>,
  ): Promise<void> {
    const current = this.detail();
    if (!current || current.routine.status !== 'DRAFT') return;

    const moveMap = new Map(moves.map((m) => [m.id, m.position]));
    const graph = this.activeGraph();
    const updatedGraph: RoutineGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => {
        const nextPos = moveMap.get(node.id);
        return nextPos ? { ...node, position: nextPos } : node;
      }),
    };

    try {
      await this.api.saveDraftGraph(current.routine.id, updatedGraph);
      await this.store.loadRoutine(current.routine.id);
    } catch {
      // Игнорируем отказ при неполном config в черновике до T10
    }
  }

  routineStatusClass(status: string): string {
    switch (status) {
      case 'DEMO':
        return 'border border-dashed border-[var(--el-demo)] bg-[rgba(210,153,34,0.16)] text-[var(--el-demo)]';
      case 'PUBLISHED':
        return 'border border-[var(--el-success)] bg-[rgba(46,160,67,0.16)] text-[var(--el-success)]';
      default:
        return 'border border-[var(--el-border)] bg-[var(--el-bg-canvas)] text-[var(--el-text-muted)]';
    }
  }

  private async loadRoutineAndRun(routineId: string): Promise<void> {
    try {
      await this.store.loadRoutine(routineId);
      const runs = await this.api.listRuns({ routineId, limit: 1 });
      const latest = runs[0];
      if (latest && this.routeRoutineId() === routineId) {
        this.subscribeRunRoom(latest.id);
        this.runProgress.set({
          runId: latest.id,
          status: latest.status,
          itemsTotal: latest.itemsTotal,
          itemsDone: latest.itemsDone,
          itemsFailed: latest.itemsFailed,
          perNode: {},
        });
      }
    } catch {
      // ошибки отображения рутины перехватываются состоянием
    }
  }

  private subscribeRunRoom(runId: string): void {
    if (this.activeRunId === runId) return;
    this.releaseRunRoom?.();
    this.activeRunId = runId;
    this.releaseRunRoom = this.realtime.joinRoom(`run:${runId}` as RealtimeRoom);
  }
}
