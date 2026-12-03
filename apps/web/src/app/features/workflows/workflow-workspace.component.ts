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
import { MatMenuModule } from '@angular/material/menu';
import { ActivatedRoute, Router } from '@angular/router';
import type {
  ConfirmStepDecision,
  FolderTreeNode,
  GraphNodeV3,
  JsonSchema,
  RealtimeRoom,
  RunStatus,
  WorkflowGraph,
  WorkflowRunProgress,
} from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { map } from 'rxjs';
import { ApiService } from '../../core/api.service';
import { RealtimeService } from '../../core/realtime.service';
import { withNodeFocus } from '../../core/console-context';
import { PhoneConsoleService } from '../../core/phone-console.service';
import { ShellStoreService } from '../../core/shell-store.service';
import { WorkflowExportService } from '../../core/workflow-export.service';
import { DialogsService } from '../../dialogs/dialogs.service';
import { NodeConfigFormComponent } from './node-config-form.component';
import { WorkflowCanvasComponent, type CanvasEdgeCreate } from './workflow-canvas.component';
import { WorkflowJobPanelComponent } from './workflow-job-panel.component';
import { RunStepLogComponent } from './run-step-log.component';
import { apiErrorMessage } from '../../core/api-error';

function findFirstWorkflowId(nodes: FolderTreeNode[]): string | null {
  for (const folder of nodes) {
    const first = (folder.workflows ?? folder.routines)[0];
    if (first) return first.id;
    const nested = findFirstWorkflowId(folder.children);
    if (nested) return nested;
  }
  return null;
}

interface PendingConfirm {
  stepId: string;
  nodeId: string;
  itemLabel: string;
  inputPreview: unknown;
}

const ACTIVE_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  'QUEUED',
  'RUNNING',
  'AWAITING_CONFIRM',
  'PAUSED_ALERT',
]);

/** Экран рабочей области сценария: заголовок, запуск, холст графа и инспектор узла (§14.2). */
@Component({
  selector: 'els-workflow-workspace',
  imports: [
    JsonPipe,
    FormsModule,
    MatMenuModule,
    TranslatePipe,
    NodeConfigFormComponent,
    WorkflowCanvasComponent,
    WorkflowJobPanelComponent,
    RunStepLogComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="flex h-full flex-col bg-[var(--el-bg-canvas)] text-[var(--el-text)]">
      @if (detail(); as current) {
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--el-border)] bg-[var(--el-bg-surface)] px-4 py-2.5"
        >
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <h1 class="truncate text-sm font-semibold text-[var(--el-text)]">
              {{ current.workflow.name }}
            </h1>
            <span
              class="rounded px-2 py-0.5 text-[11px] font-semibold"
              [class]="workflowStatusClass(current.workflow.status)"
              data-testid="workspace-workflow-status"
            >
              {{ 'STATUS.' + current.workflow.status | translate }}
            </span>
            @if (activeVersion()?.gitBranch; as branch) {
              <span class="font-mono text-xs text-[var(--el-text-muted)]">
                {{ 'CANVAS.BRANCH_LABEL' | translate: { branch } }}
              </span>
            }
            @if (current.workflow.status === 'PUBLISHED') {
              <span class="text-xs text-[var(--el-text-muted)]">
                {{ 'CANVAS.READONLY_NOTICE' | translate }}
              </span>
            }
          </div>

          <div class="flex items-center gap-2">
            <!-- V3-11b: каталог узлов и действия над сценарием — здесь, а не в шапке приложения. -->
            @if (canAddNodes()) {
              <button
                type="button"
                class="els-btn inline-flex items-center gap-1"
                data-testid="workspace-add-node"
                [attr.title]="'WORKSPACE.ADD_NODE_HINT' | translate"
                (click)="openNodeCatalog()"
              >
                <span aria-hidden="true" class="text-sm leading-none">+</span>
                {{ 'WORKSPACE.ADD_NODE' | translate }}
              </button>
            }
            @if (runActive()) {
              <button
                type="button"
                class="els-btn"
                data-testid="run-cancel"
                [disabled]="cancellingRun()"
                (click)="cancelRun()"
              >
                ■ {{ 'CANVAS.RUN_CANCEL' | translate }}
              </button>
            }
            @if (current.workflow.status === 'PUBLISHED' && !current.workflow.worktreeJobId) {
              @if (editing()) {
                <form class="flex items-center gap-1" (ngSubmit)="startEdit()">
                  <input
                    name="editPrompt"
                    data-testid="edit-workflow-prompt"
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
                  data-testid="edit-workflow"
                  (click)="editing.set(true)"
                >
                  {{ 'WIZARD.EDIT_WORKFLOW' | translate }}
                </button>
              }
            }
            <button
              type="button"
              class="rounded-[var(--el-radius)] bg-[var(--el-accent)] px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110 disabled:opacity-50"
              [disabled]="startingRun() || current.workflow.status === 'ARCHIVED'"
              (click)="startRun()"
            >
              ▶
              {{
                (current.workflow.status === 'DEMO'
                  ? 'CANVAS.RUN_DEMO_BUTTON'
                  : 'CANVAS.RUN_BUTTON'
                ) | translate
              }}
            </button>
            <button
              type="button"
              class="els-btn px-2"
              [matMenuTriggerFor]="workflowMenu"
              [attr.aria-label]="'WORKSPACE.MORE_ACTIONS' | translate"
              data-testid="workspace-more"
            >
              ⋯
            </button>
            <mat-menu #workflowMenu="matMenu" xPosition="before">
              <button mat-menu-item type="button" (click)="dialogs.openCatalog()">
                {{ 'WORKSPACE.NODE_CATALOG' | translate }}
              </button>
              <button
                mat-menu-item
                type="button"
                [disabled]="!canAddNodes()"
                (click)="dialogs.openAddNode()"
              >
                {{ 'WORKSPACE.CREATE_NODE_BY_PROMPT' | translate }}
              </button>
              <button
                mat-menu-item
                type="button"
                (click)="dialogs.openRenameWorkflow(current.workflow.id, current.workflow.name)"
              >
                {{ 'TREE.RENAME' | translate }}
              </button>
              <button
                mat-menu-item
                type="button"
                data-testid="workspace-export"
                (click)="exporter.exportToFile(current.workflow.id)"
              >
                {{ 'TREE.EXPORT_JSON' | translate }}
              </button>
            </mat-menu>
          </div>
        </div>

        <div class="relative flex flex-1 min-h-0 overflow-hidden">
          <div class="relative flex-1 min-w-0">
            <els-workflow-canvas
              [graph]="activeGraph()"
              [runProgress]="runProgress()"
              [portCounts]="portCounts()"
              [nodes]="store.nodes()"
              [selectedNodeId]="selectedNodeId()"
              (nodeSelected)="onNodeSelected($event)"
              (nodesMoved)="onNodesMoved($event)"
              (edgeCreated)="onEdgeCreated($event)"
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
                  (click)="onNodeSelected(null)"
                >
                  ✕
                </button>
              </div>

              <dl class="mt-3 flex flex-col gap-2">
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_NODE' | translate }}
                  </dt>
                  <dd class="font-mono text-[var(--el-text)]">{{ node.nodeType }}</dd>
                </div>
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_VERSION' | translate }}
                  </dt>
                  <dd class="font-mono text-[var(--el-text)]">{{ node.nodeVersion }}</dd>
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
                @if (node.activation; as act) {
                  <div>
                    <dt class="text-[var(--el-text-muted)]">
                      {{ 'CANVAS.INSPECTOR_ACTIVATION' | translate }}
                    </dt>
                    <dd class="font-mono text-[var(--el-text)]" data-testid="inspector-activation">
                      {{ act.mode }}
                    </dd>
                  </div>
                }
                <!-- V3-11a: подключение узла (QR, вебхук, проверка QuickJS) — экран в пульте. -->
                <button
                  type="button"
                  class="els-btn w-full"
                  data-testid="inspector-open-in-phone"
                  (click)="openNodeInPhone(node)"
                >
                  {{ 'PHONE.OPEN_NODE' | translate }}
                </button>
                <div>
                  <dt class="text-[var(--el-text-muted)]">
                    {{ 'CANVAS.INSPECTOR_CONFIG' | translate }}
                  </dt>
                  <dd class="mt-1">
                    <els-node-config-form
                      [schema]="selectedNodeSchema()"
                      [config]="node.config"
                      [editable]="current.workflow.status === 'DRAFT'"
                      (save)="saveNodeConfig(node.id, $event)"
                    />
                  </dd>
                </div>
                @if (current.workflow.status === 'DRAFT') {
                  <div>
                    <dt class="text-[var(--el-text-muted)]">
                      {{ 'CANVAS.INSPECTOR_EDGES' | translate }}
                    </dt>
                    <dd class="mt-1 flex flex-col gap-1">
                      @for (edge of selectedNodeEdges(); track edge.id) {
                        <div
                          class="flex items-center justify-between gap-2 rounded border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1"
                        >
                          <span class="truncate">
                            {{ nodeLabel(edge.from) }} → {{ nodeLabel(edge.to) }}
                          </span>
                          <button
                            type="button"
                            class="text-[var(--el-danger)] hover:underline"
                            data-testid="remove-edge"
                            (click)="removeEdge(edge.id)"
                          >
                            ✕
                          </button>
                        </div>
                      } @empty {
                        <span class="text-[var(--el-text-muted)]">
                          {{ 'CANVAS.INSPECTOR_NO_EDGES' | translate }}
                        </span>
                      }
                    </dd>
                  </div>
                  <div class="border-t border-[var(--el-border)] pt-2">
                    <button
                      type="button"
                      class="els-btn-danger w-full"
                      data-testid="delete-node"
                      (click)="removeNode(node.id)"
                    >
                      {{ 'CANVAS.INSPECTOR_DELETE_NODE' | translate }}
                    </button>
                  </div>
                }
              </dl>
            </aside>
          }

          @if (current.workflow.worktreeJobId; as jobId) {
            <els-workflow-job-panel
              [jobId]="jobId"
              [workflowId]="current.workflow.id"
              [graph]="activeGraph()"
              [workflowStatus]="current.workflow.status"
              [selectedNode]="selectedNode()"
            />
          }
        </div>

        @for (confirm of pendingConfirms(); track confirm.stepId) {
          <div
            class="flex flex-wrap items-center gap-3 border-t border-[var(--el-demo)] bg-[var(--el-bg-surface)] px-4 py-2 text-xs"
            role="alert"
            data-testid="step-confirm-card"
          >
            <span class="font-semibold text-[var(--el-demo)]">
              {{ 'CANVAS.CONFIRM_TITLE' | translate }}
            </span>
            <span class="text-[var(--el-text)]">
              {{
                'CANVAS.CONFIRM_STEP'
                  | translate: { node: nodeLabel(confirm.nodeId), item: confirm.itemLabel }
              }}
            </span>
            @if (confirm.inputPreview !== null && confirm.inputPreview !== undefined) {
              <code
                class="max-w-md truncate font-mono text-[11px] text-[var(--el-text-muted)]"
                [title]="confirm.inputPreview | json"
                >{{ confirm.inputPreview | json }}</code
              >
            }
            <span class="ml-auto flex gap-2">
              <button
                type="button"
                class="els-btn-primary"
                data-testid="step-confirm-continue"
                [disabled]="confirmingStepId() === confirm.stepId"
                (click)="confirmStep(confirm.stepId, 'continue')"
              >
                {{ 'CANVAS.CONFIRM_CONTINUE' | translate }}
              </button>
              <button
                type="button"
                class="els-btn"
                [disabled]="confirmingStepId() === confirm.stepId"
                (click)="confirmStep(confirm.stepId, 'skip')"
              >
                {{ 'CANVAS.CONFIRM_SKIP' | translate }}
              </button>
              <button
                type="button"
                class="els-btn"
                [disabled]="confirmingStepId() === confirm.stepId"
                (click)="confirmStep(confirm.stepId, 'abort')"
              >
                {{ 'CANVAS.CONFIRM_ABORT' | translate }}
              </button>
            </span>
          </div>
        }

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
            <button
              type="button"
              class="els-btn ml-auto"
              data-testid="run-log-toggle"
              [attr.aria-expanded]="showStepLog()"
              (click)="showStepLog.update((v) => !v)"
            >
              {{ (showStepLog() ? 'RUN_LOG.HIDE' : 'RUN_LOG.SHOW') | translate }}
            </button>
          </div>
          @if (showStepLog()) {
            <els-run-step-log
              [runId]="progress.workflowRunId"
              [graph]="activeGraph()"
              [runStatus]="progress.status"
            />
          }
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
export class WorkflowWorkspaceComponent {
  readonly store = inject(ShellStoreService);
  readonly dialogs = inject(DialogsService);
  readonly exporter = inject(WorkflowExportService);
  private readonly phone = inject(PhoneConsoleService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly routeWorkflowId = toSignal(
    this.route.paramMap.pipe(map((params) => params.get('id'))),
    { initialValue: null },
  );

  readonly selectedNodeId = signal<string | null>(null);
  readonly runProgress = signal<WorkflowRunProgress | null>(null);
  /** V3-14: items по выходным портам узлов за текущий запуск (живые бейджи веток If/Merge). */
  readonly portCounts = signal<Record<string, Record<string, number>>>({});
  readonly startingRun = signal(false);
  readonly cancellingRun = signal(false);
  readonly confirmingStepId = signal<string | null>(null);
  /** Шаги текущего запуска, ждущие решения (§4.3 step_confirm). */
  readonly pendingConfirms = signal<PendingConfirm[]>([]);
  /** Журнал шагов текущего запуска под строкой прогресса. */
  readonly showStepLog = signal(false);
  readonly runActive = computed(() => {
    const status = this.runProgress()?.status;
    return status !== undefined && ACTIVE_RUN_STATUSES.has(status);
  });

  readonly detail = this.store.activeWorkflowDetail;
  openNodeCatalog(): void {
    void this.dialogs.openCatalog();
  }

  /** Узлы добавляются в черновик (DRAFT/DEMO); опубликованный сценарий меняется через «Изменить». */
  readonly canAddNodes = computed(() => {
    const status = this.detail()?.workflow.status;
    return status === 'DRAFT' || status === 'DEMO';
  });
  readonly activeVersion = computed(() => {
    const d = this.detail();
    if (!d) return null;
    if (d.workflow.status === 'PUBLISHED' && d.publishedVersion) {
      return d.publishedVersion;
    }
    return d.draftVersion ?? d.publishedVersion;
  });

  readonly activeGraph = computed<WorkflowGraph>(
    () =>
      this.activeVersion()?.graph ?? {
        schemaVersion: 2,
        nodes: [],
        edges: [],
      },
  );

  readonly selectedNode = computed<GraphNodeV3 | null>(() => {
    const id = this.selectedNodeId();
    if (!id) return null;
    return this.activeGraph().nodes.find((n) => n.id === id) ?? null;
  });

  readonly selectedNodeSchema = computed<JsonSchema | null>(() => {
    const node = this.selectedNode();
    if (!node) return null;
    const item = this.store
      .nodes()
      .find((e) => e.manifest.key === node.nodeType && e.manifest.version === node.nodeVersion);
    return item?.manifest.configSchema ?? null;
  });

  /**
   * V3-11a: выбор узла сужает контекст пульта до NODE и открывает в «телефоне» экран узла
   * (подключение: QR мессенджера, URL вебхука, проверка кода); снятие выбора — обратно WORKFLOW.
   */
  onNodeSelected(nodeId: string | null): void {
    this.selectedNodeId.set(nodeId);
    const workflowId = this.detail()?.workflow.id;
    if (!workflowId) return;
    void this.store.setConsoleContext(withNodeFocus(workflowId, nodeId));
    const node = this.selectedNode();
    if (node) this.openNodeInPhone(node);
  }

  openNodeInPhone(node: GraphNodeV3): void {
    const workflowId = this.detail()?.workflow.id;
    if (!workflowId) return;
    this.phone.openScreen({
      kind: 'node',
      workflowId,
      nodeId: node.id,
      nodeKey: node.nodeType,
      title: node.label,
    });
  }

  private activeRunId: string | null = null;
  private releaseRunRoom: (() => void) | null = null;

  constructor() {
    effect(() => {
      const id = this.routeWorkflowId();
      if (id) return;
      const firstId = findFirstWorkflowId(this.store.folders());
      if (firstId) {
        void this.router.navigate(['/workflows', firstId], { replaceUrl: true });
      } else {
        this.store.activeWorkflowId.set(null);
        this.store.activeWorkflowDetail.set(null);
      }
    });

    effect((onCleanup) => {
      const id = this.routeWorkflowId();
      this.selectedNodeId.set(null);
      this.runProgress.set(null);
      this.portCounts.set({});
      this.pendingConfirms.set([]);
      this.releaseRunRoom?.();
      this.releaseRunRoom = null;
      this.activeRunId = null;

      if (!id) return;

      void this.loadWorkflowAndRun(id);
      const releaseWorkflow = this.realtime.joinRoom(`workflow:${id}` as RealtimeRoom);
      onCleanup(() => {
        releaseWorkflow();
        this.releaseRunRoom?.();
        this.releaseRunRoom = null;
      });
    });

    this.realtime
      .on('workflow.run.progress')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((progress) => {
        const currentGraph = this.activeGraph();
        const matchesNode = currentGraph.nodes.some((n) => progress.perNode[n.id] !== undefined);
        if (
          this.activeRunId === null ||
          this.activeRunId === progress.workflowRunId ||
          matchesNode
        ) {
          this.activeRunId = progress.workflowRunId;
          this.runProgress.set(progress);
        }
      });

    this.realtime
      .on('workflow.run.started')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.workflowId !== this.routeWorkflowId()) return;
        this.subscribeRunRoom(ev.workflowRunId);
      });

    this.realtime
      .on('workflow.run.finished')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.workflowRunId !== this.activeRunId) return;
        this.runProgress.update((p) =>
          p && p.workflowRunId === ev.workflowRunId ? { ...p, status: ev.status } : p,
        );
        this.pendingConfirms.set([]);
      });

    this.realtime
      .on('workflow.run.step.awaiting_confirm')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.workflowRunId !== this.activeRunId) return;
        this.pendingConfirms.update((list) => [
          ...list.filter((c) => c.stepId !== ev.stepId),
          {
            stepId: ev.stepId,
            nodeId: ev.nodeId,
            itemLabel: ev.itemLabel ?? ev.stepId,
            inputPreview: ev.inputPreview ?? null,
          },
        ]);
      });

    this.realtime
      .on('workflow.run.step.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.workflowRunId !== this.activeRunId) return;
        const ports = ev.ports;
        if (ev.status === 'SUCCEEDED' && ports) {
          this.portCounts.update((all) => addPortCounts(all, ev.nodeId, ports));
        }
        if (ev.status === 'AWAITING_CONFIRM') return;
        this.pendingConfirms.update((list) => list.filter((c) => c.stepId !== ev.stepId));
      });

    this.realtime
      .on('workflow.graph.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        if (ev.workflowId === this.routeWorkflowId()) {
          void this.store.loadWorkflow(ev.workflowId);
        }
      });
  }

  readonly editing = signal(false);
  editPrompt = '';

  /** Правка опубликованного сценария: новый worktree и `EDIT_WORKFLOW`, мастер сразу на Этапе 2. */
  async startEdit(): Promise<void> {
    const current = this.detail();
    const text = this.editPrompt.trim();
    if (!current || !text) return;
    try {
      await this.api.createAgentJob({
        kind: 'EDIT_WORKFLOW',
        text,
        inputMode: 'text',
        workflowId: current.workflow.id,
        routineId: current.workflow.id,
        model: { agent: 'claude_cli' },
      });
      this.editing.set(false);
      this.editPrompt = '';
      await this.store.loadWorkflow(current.workflow.id);
    } catch (error) {
      this.notifyError(error);
    }
  }

  async startRun(): Promise<void> {
    const current = this.detail();
    if (!current || this.startingRun()) return;
    this.startingRun.set(true);
    try {
      const run = await this.api.startWorkflowRun(current.workflow.id);
      this.subscribeRunRoom(run.id);
      this.portCounts.set({});
      this.runProgress.set({
        workflowRunId: run.id,
        status: run.status,
        itemsTotal: run.itemsTotal,
        itemsDone: run.itemsDone,
        itemsFailed: run.itemsFailed,
        perNode: {},
      });
    } catch (error) {
      this.notifyError(error);
    } finally {
      this.startingRun.set(false);
    }
  }

  async cancelRun(): Promise<void> {
    const runId = this.activeRunId;
    if (!runId || this.cancellingRun()) return;
    this.cancellingRun.set(true);
    try {
      const run = await this.api.cancelRun(runId);
      this.runProgress.update((p) =>
        p && p.workflowRunId === run.id ? { ...p, status: run.status } : p,
      );
      this.pendingConfirms.set([]);
    } catch (error) {
      this.notifyError(error);
    } finally {
      this.cancellingRun.set(false);
    }
  }

  async confirmStep(stepId: string, decision: ConfirmStepDecision): Promise<void> {
    const runId = this.activeRunId;
    if (!runId || this.confirmingStepId()) return;
    this.confirmingStepId.set(stepId);
    try {
      const run = await this.api.confirmRunStep(runId, stepId, decision);
      this.pendingConfirms.update((list) => list.filter((c) => c.stepId !== stepId));
      this.runProgress.update((p) =>
        p && p.workflowRunId === run.id ? { ...p, status: run.status } : p,
      );
    } catch (error) {
      this.notifyError(error);
    } finally {
      this.confirmingStepId.set(null);
    }
  }

  async saveNodeConfig(nodeId: string, config: Record<string, unknown>): Promise<void> {
    const current = this.detail();
    if (!current || current.workflow.status !== 'DRAFT') return;
    const graph = this.activeGraph();
    const updatedGraph: WorkflowGraph = {
      ...graph,
      schemaVersion: 2,
      nodes: graph.nodes.map((node) => (node.id === nodeId ? { ...node, config } : node)),
    };
    try {
      await this.api.saveDraftGraph(current.workflow.id, updatedGraph);
      await this.store.loadWorkflow(current.workflow.id);
      this.store.notify(this.translate.instant('CANVAS.CONFIG_SAVED'));
    } catch (error) {
      this.notifyError(error);
    }
  }

  readonly selectedNodeEdges = computed(() => {
    const id = this.selectedNodeId();
    if (!id) return [];
    return this.activeGraph().edges.filter((edge) => edge.from === id || edge.to === id);
  });

  nodeLabel(nodeId: string): string {
    return this.activeGraph().nodes.find((n) => n.id === nodeId)?.label ?? nodeId;
  }

  async onEdgeCreated(edge: CanvasEdgeCreate): Promise<void> {
    const current = this.detail();
    if (!current || current.workflow.status !== 'DRAFT') return;
    const graph = this.activeGraph();
    const duplicate = graph.edges.some(
      (e) =>
        e.from === edge.from &&
        e.to === edge.to &&
        e.fromPort === edge.fromPort &&
        e.toPort === edge.toPort,
    );
    if (duplicate) return;

    const updatedGraph: WorkflowGraph = {
      ...graph,
      schemaVersion: 2,
      edges: [
        ...graph.edges,
        {
          id: crypto.randomUUID(),
          from: edge.from,
          fromPort: edge.fromPort,
          to: edge.to,
          toPort: edge.toPort,
        },
      ],
    };
    try {
      await this.api.saveDraftGraph(current.workflow.id, updatedGraph);
      await this.store.loadWorkflow(current.workflow.id);
    } catch (error) {
      this.notifyError(error);
    }
  }

  async removeEdge(edgeId: string): Promise<void> {
    const current = this.detail();
    if (!current || current.workflow.status !== 'DRAFT') return;
    const graph = this.activeGraph();
    const updatedGraph: WorkflowGraph = {
      ...graph,
      schemaVersion: 2,
      edges: graph.edges.filter((edge) => edge.id !== edgeId),
    };
    try {
      await this.api.saveDraftGraph(current.workflow.id, updatedGraph);
      await this.store.loadWorkflow(current.workflow.id);
    } catch (error) {
      this.notifyError(error);
    }
  }

  async removeNode(nodeId: string): Promise<void> {
    const current = this.detail();
    if (!current || current.workflow.status !== 'DRAFT') return;
    const graph = this.activeGraph();
    const updatedGraph: WorkflowGraph = {
      ...graph,
      schemaVersion: 2,
      nodes: graph.nodes.filter((node) => node.id !== nodeId),
      edges: graph.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId),
    };
    try {
      await this.api.saveDraftGraph(current.workflow.id, updatedGraph);
      this.selectedNodeId.set(null);
      await this.store.loadWorkflow(current.workflow.id);
    } catch (error) {
      this.notifyError(error);
    }
  }

  async onNodesMoved(
    moves: Array<{ id: string; position: { x: number; y: number } }>,
  ): Promise<void> {
    const current = this.detail();
    if (!current || current.workflow.status !== 'DRAFT') return;

    const moveMap = new Map(moves.map((m) => [m.id, m.position]));
    const graph = this.activeGraph();
    const updatedGraph: WorkflowGraph = {
      ...graph,
      schemaVersion: 2,
      nodes: graph.nodes.map((node) => {
        const nextPos = moveMap.get(node.id);
        return nextPos ? { ...node, position: nextPos } : node;
      }),
    };

    try {
      await this.api.saveDraftGraph(current.workflow.id, updatedGraph);
      await this.store.loadWorkflow(current.workflow.id);
    } catch (error) {
      // Позиции не сохранились (например, черновик не проходит валидацию) — холст вернётся к сохранённому
      this.notifyError(error);
      await this.store.loadWorkflow(current.workflow.id).catch(() => null);
    }
  }

  workflowStatusClass(status: string): string {
    switch (status) {
      case 'DEMO':
        return 'border border-dashed border-[var(--el-demo)] bg-[rgba(210,153,34,0.16)] text-[var(--el-demo)]';
      case 'PUBLISHED':
        return 'border border-[var(--el-success)] bg-[rgba(46,160,67,0.16)] text-[var(--el-success)]';
      default:
        return 'border border-[var(--el-border)] bg-[var(--el-bg-canvas)] text-[var(--el-text-muted)]';
    }
  }

  private async loadWorkflowAndRun(workflowId: string): Promise<void> {
    try {
      await this.store.loadWorkflow(workflowId);
      const runs = await this.api.listWorkflowRuns(workflowId, { limit: 1 });
      const latest = runs[0];
      if (latest && this.routeWorkflowId() === workflowId) {
        this.subscribeRunRoom(latest.id);
        this.runProgress.set({
          workflowRunId: latest.id,
          status: latest.status,
          itemsTotal: latest.itemsTotal,
          itemsDone: latest.itemsDone,
          itemsFailed: latest.itemsFailed,
          perNode: {},
        });
        if (latest.status === 'AWAITING_CONFIRM') {
          const steps = await this.api.listRunSteps(latest.id, { status: 'AWAITING_CONFIRM' });
          if (this.activeRunId === latest.id) {
            this.pendingConfirms.set(
              steps.map((step) => ({
                stepId: step.id,
                nodeId: step.nodeId,
                itemLabel: step.itemLabel,
                inputPreview: null,
              })),
            );
          }
        }
      }
    } catch (error) {
      this.notifyError(error);
    }
  }

  private notifyError(error: unknown): void {
    this.store.notify(
      apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
      'error',
    );
  }

  private subscribeRunRoom(runId: string): void {
    if (this.activeRunId === runId) return;
    this.releaseRunRoom?.();
    this.activeRunId = runId;
    this.pendingConfirms.set([]);
    this.releaseRunRoom = this.realtime.joinRoom(`run:${runId}` as RealtimeRoom);
  }
}

/** Счётчики портов шага добавляются к накопленным за запуск (`nodeId → port → n`). */
export function addPortCounts(
  all: Readonly<Record<string, Record<string, number>>>,
  nodeId: string,
  ports: Readonly<Record<string, number>>,
): Record<string, Record<string, number>> {
  const current = { ...(all[nodeId] ?? {}) };
  for (const [port, n] of Object.entries(ports)) current[port] = (current[port] ?? 0) + n;
  return { ...all, [nodeId]: current };
}
