import {
  AGENT_V3_PATH_ALLOWLIST,
  DEFAULT_NAMESPACE,
  DEFAULT_TENANT_ID,
  agentBranchName,
  type DiffFile,
} from '@elsync/shared';
import {
  ChangeDetectionStrategy,
  Component,
  type OnDestroy,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type {
  JsonSchema,
  NodeCatalogItem,
  SandboxEvalResponse,
  WorkflowGraph,
  WorkersHealth,
  WorkflowRunProgress,
} from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { MOCK_HEALTH } from '../testing/mock-fixtures';
import { MockBackend } from '../dev/mock-api/mock-backend';
import { ChatPanelComponent } from '../features/chat/chat-panel.component';
import { CliAgentsTabComponent } from '../features/settings/tabs/cli-agents-tab.component';
import { PhoneConsoleComponent } from '../features/phone/phone-console.component';
import { PhoneDataScreenComponent } from '../features/phone/phone-data-screen.component';
import { PhoneFrameComponent } from '../features/phone/phone-frame.component';
import { PhoneNodeScreenComponent } from '../features/phone/phone-node-screen.component';
import { PhoneSettingsScreenComponent } from '../features/phone/phone-settings-screen.component';
import { WorkflowChatCardComponent } from '../features/command-chat/cards/workflow-chat-card.component';
import { WorkflowGraphDrawerComponent } from '../features/command-chat/workflow-graph-drawer.component';
import { AgentJobSession } from '../features/agent-job/agent-job.session';
import { UserInputCardComponent } from '../features/agent-job/user-input-card.component';
import { LocalProvidersBannerComponent } from '../features/settings/local-providers-banner.component';
import { NodeConfigFormComponent } from '../features/workflows/node-config-form.component';
import { WorkflowCanvasComponent } from '../features/workflows/workflow-canvas.component';
import { WebhookInspectorComponent } from '../features/workflows/webhook-inspector.component';
import { QuickJsInspectorComponent } from '../features/workflows/quickjs-inspector.component';
import { TokenBudgetsPanelComponent } from '../features/settings/tabs/token-budgets-panel.component';
import { MOCK_TOKEN_BUDGETS } from '../testing/mock-fixtures';
import { hottestBudget } from '../core/shell-store.service';
import { RunStepLogComponent } from '../features/workflows/run-step-log.component';
import { WorkflowTreeComponent } from '../layout/workflow-tree/workflow-tree.component';
import { TopBarComponent } from '../layout/top-bar/top-bar.component';
import { QueueModeBadgeComponent } from '../layout/top-bar/queue-mode-badge.component';
import { NodeCardComponent } from '../shared/node-card/node-card.component';
import { ApiProbeComponent } from './api-probe.component';
import { LabInteractiveCardsComponent } from './lab-interactive-cards.component';
import { LabSubagentInstructionsComponent } from './lab-subagent-instructions.component';
import { MOCK_WEBHOOK_INFO, NODE_CARDS, TRIGGER_V3_CARDS } from '../testing/node-v3-fixtures';
import { ExecutionDataViewerComponent } from '../shared/execution-data-viewer/execution-data-viewer.component';
import { SimilarExperienceComponent } from '../shared/similar-experience/similar-experience.component';
import { EXECUTION_ITEMS } from '../testing/execution-data-fixtures';
import { FLOW_CATALOG, FLOW_GRAPH, FLOW_PORT_COUNTS } from '../testing/flow-fixtures';
import {
  FOLDER_TREE,
  NODE_BW,
  NODE_CATALOG,
  NODE_RECEIVER,
  NODE_SOURCE,
  RUN_ID,
  WORKFLOW_GRAPH,
  WORKFLOW_ID,
} from '../testing/fixtures';
import { MOCK_CHAT_THREADS, MOCK_STREAM_THREAD, MOCK_USER_INPUT } from '../testing/mock-fixtures';
import {
  LAB_SECTIONS,
  LAB_STATES,
  effectiveLabState,
  labSectionKey,
  parseLabState,
  type LabSection,
  type LabState,
} from './lab-sections';

const EMPTY_GRAPH: WorkflowGraph = { schemaVersion: 2, nodes: [], edges: [] };

const RUN_PROGRESS: WorkflowRunProgress = {
  workflowRunId: RUN_ID,
  status: 'RUNNING',
  itemsTotal: 100,
  itemsDone: 42,
  itemsFailed: 1,
  perNode: {
    [NODE_SOURCE]: { done: 43, failed: 0 },
    [NODE_BW]: { done: 42, failed: 1 },
    [NODE_RECEIVER]: { done: 41, failed: 0 },
  },
};

const CONFIG_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['folderPath'],
  properties: {
    folderPath: { type: 'string', title: 'Папка', description: 'Абсолютный путь на устройстве' },
    quality: { type: 'integer', title: 'Качество JPEG' },
    keepExif: { type: 'boolean', title: 'Сохранять EXIF' },
    mode: { type: 'string', title: 'Режим', enum: ['luminance', 'average', 'desaturate'] },
    extra: { type: 'object', title: 'Доп. параметры (JSON)' },
  },
};

function byKind(kind: NodeCatalogItem['manifest']['kind']): NodeCatalogItem[] {
  return NODE_CATALOG.filter((item) => item.manifest.kind === kind);
}

/**
 * Dev-only галерея компонентов `/lab` (V3-01, UI-First): секции по тикетам и переключатель
 * состояний `populated / empty / loading / error`. Состояние — в query (`?ticket=&section=&state=`),
 * поэтому каждое состояние открывается прямой ссылкой (`pnpm ui:snap`).
 * Для API-секций состояние задаёт сценарий `MockBackend` (есть только в `pnpm dev:ui`).
 */
@Component({
  selector: 'els-lab-page',
  imports: [
    RouterLink,
    TranslatePipe,
    TopBarComponent,
    QueueModeBadgeComponent,
    WorkflowTreeComponent,
    WorkflowCanvasComponent,
    NodeConfigFormComponent,
    WebhookInspectorComponent,
    QuickJsInspectorComponent,
    TokenBudgetsPanelComponent,
    RunStepLogComponent,
    ChatPanelComponent,
    CliAgentsTabComponent,
    PhoneConsoleComponent,
    PhoneDataScreenComponent,
    PhoneFrameComponent,
    PhoneNodeScreenComponent,
    PhoneSettingsScreenComponent,
    WorkflowChatCardComponent,
    WorkflowGraphDrawerComponent,
    LabInteractiveCardsComponent,
    LabSubagentInstructionsComponent,
    LocalProvidersBannerComponent,
    SimilarExperienceComponent,
    UserInputCardComponent,
    ApiProbeComponent,
    ExecutionDataViewerComponent,
    NodeCardComponent,
  ],
  /** Карточки агентской задачи (запрос ввода) работают через сессию задачи. */
  providers: [AgentJobSession],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full overflow-auto' },
  template: `
    <div class="flex min-h-full flex-col md:flex-row" data-testid="lab-page">
      <nav
        [attr.aria-label]="'LAB.SECTIONS' | translate"
        class="shrink-0 border-b border-[var(--el-border)] bg-[var(--el-bg-surface)] p-3 text-xs md:w-56 md:border-b-0 md:border-r"
      >
        <h1 class="mb-2 text-sm font-semibold">🧪 {{ 'LAB.TITLE' | translate }}</h1>

        <p class="mb-1 text-[var(--el-text-muted)]">{{ 'LAB.TICKET_FILTER' | translate }}</p>
        <div class="mb-3 flex flex-wrap gap-1" data-testid="lab-ticket-filter">
          <a
            [routerLink]="[]"
            [queryParams]="{ ticket: null, section: null }"
            queryParamsHandling="merge"
            [class]="chipClass(ticket() === null)"
            >{{ 'LAB.ALL' | translate }}</a
          >
          @for (t of tickets; track t) {
            <a
              [routerLink]="[]"
              [queryParams]="{ ticket: t, section: null }"
              queryParamsHandling="merge"
              [class]="chipClass(ticket() === t)"
              >{{ t }}</a
            >
          }
        </div>

        <p class="mb-1 text-[var(--el-text-muted)]">{{ 'LAB.SECTIONS' | translate }}</p>
        <ul class="flex flex-wrap gap-1 md:flex-col">
          <li>
            <a
              [routerLink]="[]"
              [queryParams]="{ section: null }"
              queryParamsHandling="merge"
              [class]="linkClass(sectionId() === null)"
              >{{ 'LAB.ALL_SECTIONS' | translate }}</a
            >
          </li>
          @for (s of ticketSections(); track s.id) {
            <li>
              <a
                [routerLink]="[]"
                [queryParams]="{ section: s.id }"
                queryParamsHandling="merge"
                [class]="linkClass(sectionId() === s.id)"
                >{{ sectionKey(s.id) + '.TITLE' | translate }}</a
              >
            </li>
          }
        </ul>
      </nav>

      <section class="min-w-0 flex-1 space-y-3 p-3 md:p-4">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="text-[var(--el-text-muted)]">{{ 'LAB.STATE' | translate }}</span>
          <div
            role="radiogroup"
            [attr.aria-label]="'LAB.STATE' | translate"
            class="inline-flex overflow-hidden rounded-[var(--el-radius)] border border-[var(--el-border)]"
            data-testid="lab-state-switcher"
          >
            @for (st of states; track st) {
              <a
                role="radio"
                [attr.aria-checked]="state() === st"
                [routerLink]="[]"
                [queryParams]="{ state: st }"
                queryParamsHandling="merge"
                [attr.data-state]="st"
                class="px-2.5 py-1 no-underline"
                [class]="
                  state() === st
                    ? 'bg-[rgba(47,129,247,0.25)] text-[var(--el-text)]'
                    : 'text-[var(--el-text-muted)] hover:text-[var(--el-text)]'
                "
                >{{ 'LAB.STATES.' + st.toUpperCase() | translate }}</a
              >
            }
          </div>

          @if (mock; as backend) {
            <div
              class="ml-auto flex flex-wrap items-center gap-1"
              data-testid="lab-realtime-simulator"
            >
              <span class="text-[var(--el-text-muted)]">{{
                'LAB.REALTIME.TITLE' | translate
              }}</span>
              <button type="button" [class]="buttonClass" (click)="simulateRun(backend)">
                {{ 'LAB.REALTIME.START_RUN' | translate }}
              </button>
              <button type="button" [class]="buttonClass" (click)="setCore(backend, 'degraded')">
                {{ 'LAB.REALTIME.CORE_DEGRADED' | translate }}
              </button>
              <button type="button" [class]="buttonClass" (click)="setCore(backend, 'active')">
                {{ 'LAB.REALTIME.CORE_ACTIVE' | translate }}
              </button>
              <button type="button" [class]="buttonClass" (click)="backend.simulateAlert()">
                {{ 'LAB.REALTIME.ALERT' | translate }}
              </button>
            </div>
          }
        </div>

        @if (!mock) {
          <p
            class="rounded-[var(--el-radius)] border border-[var(--el-demo)] px-3 py-2 text-xs text-[var(--el-demo)]"
            data-testid="lab-no-mock"
          >
            {{ 'LAB.NO_MOCK' | translate }}
          </p>
        }

        @if (applied() === renderKey()) {
          @for (s of visibleSections(); track s.id) {
            <article
              class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)]"
              data-testid="lab-section"
              [attr.data-section]="s.id"
              [attr.data-state]="stateFor(s)"
            >
              <header
                class="flex flex-wrap items-center gap-2 border-b border-[var(--el-border)] px-3 py-2 text-xs"
              >
                <h2 class="text-sm font-semibold">{{ sectionKey(s.id) + '.TITLE' | translate }}</h2>
                <span class="rounded border border-[var(--el-border)] px-1.5 text-[10px]">{{
                  s.ticket
                }}</span>
                <span class="text-[var(--el-text-muted)]">{{
                  sectionKey(s.id) + '.DESC' | translate
                }}</span>
                @if (stateFor(s) !== state()) {
                  <span class="text-[var(--el-demo)]">{{
                    'LAB.STATE_FALLBACK'
                      | translate: { state: ('LAB.STATES.' + state().toUpperCase() | translate) }
                  }}</span>
                }
              </header>
              <div class="p-3">
                @switch (s.id) {
                  @case ('top-bar') {
                    <els-top-bar
                      [coreStatus]="topBarStatus(stateFor(s))"
                      [tenantId]="filled(s) ? tenantId : null"
                      [openAlertsCount]="filled(s) ? 3 : 0"
                      [devicesCount]="filled(s) ? 2 : 0"
                      [tokenBudget]="filled(s) ? { tokens: 184200, costUsd: 1.37 } : null"
                    />
                  }
                  @case ('workflow-tree') {
                    <div class="h-72 w-64 border border-[var(--el-border)]">
                      <els-workflow-tree
                        [folders]="filled(s) ? folders : []"
                        [selectedWorkflowId]="filled(s) ? workflowId : null"
                      />
                    </div>
                  }
                  @case ('workflow-canvas') {
                    <div class="h-80 border border-[var(--el-border)]">
                      <els-workflow-canvas
                        [graph]="filled(s) ? graph : emptyGraph"
                        [runProgress]="filled(s) ? runProgress : null"
                        [nodes]="catalog"
                      />
                    </div>
                  }
                  @case ('flow-branch-merge') {
                    <div class="flex flex-col gap-2" data-testid="flow-branch-merge">
                      <p class="text-xs text-[var(--el-text-muted)]">
                        {{ (filled(s) ? 'LAB.FLOW.RUN_BADGES' : 'LAB.FLOW.NO_RUN') | translate }}
                      </p>
                      <div class="h-[28rem] border border-[var(--el-border)]">
                        <els-workflow-canvas
                          [graph]="flowGraph"
                          [nodes]="flowCatalog"
                          [portCounts]="filled(s) ? flowPortCounts : {}"
                        />
                      </div>
                    </div>
                  }
                  @case ('node-config-form') {
                    <div class="max-w-md">
                      <els-node-config-form
                        [schema]="filled(s) ? configSchema : null"
                        [config]="{
                          folderPath: '/Users/owner/Pictures',
                          quality: 85,
                          keepExif: true,
                        }"
                        [editable]="true"
                      />
                    </div>
                  }
                  @case ('run-step-log') {
                    <els-run-step-log [runId]="runId" [graph]="graph" runStatus="PARTIAL" />
                  }
                  @case ('chat-panel') {
                    <div class="h-[28rem] max-w-md border border-[var(--el-border)]">
                      <els-chat-panel [thread]="filled(s) ? chatThread : null" />
                    </div>
                  }
                  @case ('console-composer') {
                    <div class="flex flex-wrap gap-6" data-testid="lab-console-composer">
                      <div class="h-[40rem] w-[420px] border border-[var(--el-border)]">
                        <els-chat-panel variant="phone" [thread]="filled(s) ? chatThread : null" />
                      </div>
                      <div class="h-[40rem] w-[720px] border border-[var(--el-border)]">
                        <els-chat-panel
                          variant="console"
                          [thread]="filled(s) ? chatThread : null"
                        />
                      </div>
                    </div>
                  }
                  @case ('chat-streaming') {
                    <div
                      class="h-[40rem] max-w-md border border-[var(--el-border)]"
                      data-testid="lab-chat-streaming"
                    >
                      <els-chat-panel variant="phone" [thread]="filled(s) ? streamThread : null" />
                    </div>
                  }
                  @case ('phone-console') {
                    <div class="h-[860px] w-[420px]" data-testid="lab-phone-console">
                      <els-phone-console [closable]="false" />
                    </div>
                  }
                  @case ('phone-screens') {
                    <div class="flex flex-wrap gap-6" data-testid="lab-phone-screens">
                      <div class="h-[760px] w-[380px]">
                        <els-phone-frame coreStatus="active">
                          <els-phone-node-screen
                            class="min-h-0 flex-1 pt-3"
                            [workflowId]="workflowId"
                            nodeId="lab-whatsapp"
                            nodeKey="whatsapp.baileys.trigger"
                            title="WhatsApp"
                          />
                        </els-phone-frame>
                      </div>
                      <div class="h-[760px] w-[380px]">
                        <els-phone-frame coreStatus="active">
                          <els-phone-settings-screen
                            class="min-h-0 flex-1 pt-3"
                            section="providers"
                          />
                        </els-phone-frame>
                      </div>
                      <div class="h-[760px] w-[380px]">
                        <els-phone-frame coreStatus="active">
                          <els-phone-data-screen
                            class="min-h-0 flex-1 pt-3"
                            title="Шаг 2 · выход"
                            [source]="{ type: 'items', items: filled(s) ? executionItems : [] }"
                          />
                        </els-phone-frame>
                      </div>
                    </div>
                  }
                  @case ('workflow-graph-drawer') {
                    <div
                      class="flex flex-col gap-3 md:flex-row"
                      data-testid="lab-workflow-graph-drawer"
                    >
                      <div class="md:w-1/2">
                        <els-workflow-chat-card [workflowId]="workflowId" />
                      </div>
                      <div class="h-[30rem] border border-[var(--el-border)] md:w-1/2">
                        <els-workflow-graph-drawer [workflowId]="workflowId" />
                      </div>
                    </div>
                  }
                  @case ('chat-interactive-cards') {
                    <els-lab-interactive-cards />
                  }
                  @case ('local-providers') {
                    <els-local-providers-banner />
                  }
                  @case ('similar-experience') {
                    <div class="max-w-md">
                      <els-similar-experience query="ч/б фото из Drive" />
                    </div>
                  }
                  @case ('execution-data-viewer') {
                    <els-execution-data-viewer [items]="filled(s) ? executionItems : []" />
                  }
                  @case ('node-cards-v3') {
                    <div class="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3">
                      @for (card of filled(s) ? nodeCards : []; track card.item.manifest.key) {
                        <els-node-card
                          [item]="card.item"
                          [activation]="card.activation ?? null"
                          [receipt]="card.receipt ?? null"
                        />
                      } @empty {
                        <p class="text-xs text-[var(--el-text-muted)]">
                          {{ 'NODE_V3.EMPTY' | translate }}
                        </p>
                      }
                    </div>
                  }
                  @case ('graph-triggers-webhook') {
                    <div class="flex flex-col gap-3" data-testid="graph-triggers-webhook">
                      <div class="max-w-lg">
                        <els-webhook-inspector [staticInfo]="filled(s) ? webhookInfo : null" />
                      </div>
                      <div class="grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3">
                        @for (card of filled(s) ? triggerCards : []; track card.item.manifest.key) {
                          <els-node-card
                            [item]="card.item"
                            [activation]="card.activation ?? null"
                          />
                        } @empty {
                          <p class="text-xs text-[var(--el-text-muted)]">
                            {{ 'NODE_V3.EMPTY' | translate }}
                          </p>
                        }
                      </div>
                    </div>
                  }
                  @case ('quickjs-sandbox') {
                    <div class="max-w-2xl" data-testid="lab-quickjs-sandbox">
                      <els-quickjs-inspector
                        [staticResult]="filled(s) ? quickJsSampleResult : null"
                      />
                    </div>
                  }
                  @case ('token-budgets') {
                    <div class="flex flex-col gap-3" data-testid="lab-token-budgets">
                      <els-top-bar
                        coreStatus="active"
                        [tenantId]="tenantId"
                        [tokenBudget]="
                          filled(s)
                            ? { tokens: 331650, costUsd: 1.27, budget: labHotBudget }
                            : { tokens: 0, costUsd: 0, budget: null }
                        "
                      />
                      <div class="max-w-3xl">
                        <els-token-budgets-panel [staticBudgets]="filled(s) ? labBudgets : []" />
                      </div>
                    </div>
                  }
                  @case ('queue-mode-status') {
                    <div class="flex flex-col gap-2 text-xs" data-testid="queue-mode-status">
                      <els-queue-mode-badge
                        [workers]="filled(s) ? workersHealthy : workersDegraded"
                        processRole="main"
                      />
                      <p class="text-[var(--el-text-muted)]">
                        {{
                          (filled(s) ? 'LAB.QUEUE_MODE.HEALTHY' : 'LAB.QUEUE_MODE.DEGRADED')
                            | translate
                        }}
                      </p>
                    </div>
                  }
                  @case ('dag-step-inspector') {
                    <div class="flex flex-col gap-3 text-xs" data-testid="dag-step-inspector">
                      <ol class="flex flex-col gap-1">
                        @for (st of filled(s) ? dagSteps : []; track st.node) {
                          <li
                            class="flex flex-wrap items-center gap-2 rounded border border-[var(--el-border)] px-2 py-1"
                            [attr.data-node]="st.node"
                            [attr.data-status]="st.status"
                          >
                            <span class="min-w-40 font-mono">{{ st.node }}</span>
                            <span
                              [class]="
                                st.status === 'SUCCEEDED'
                                  ? 'text-[var(--el-success)]'
                                  : 'text-[var(--el-text-muted)]'
                              "
                              >{{ st.status }}</span
                            >
                            @for (port of st.ports; track port[0]) {
                              <span class="rounded border border-[var(--el-border)] px-1 font-mono">
                                {{ port[0] }}: {{ port[1] }}
                              </span>
                            }
                            @if (st.status === 'SKIPPED') {
                              <span class="text-[var(--el-text-muted)]">
                                {{ 'LAB.DAG.BRANCH_INACTIVE' | translate }}
                              </span>
                            }
                          </li>
                        } @empty {
                          <li class="text-[var(--el-text-muted)]">
                            {{ 'LAB.DAG.EMPTY' | translate }}
                          </li>
                        }
                      </ol>
                      <p class="text-[var(--el-text-muted)]">
                        {{ 'LAB.DAG.MERGED_INPUT' | translate }}
                      </p>
                      <els-execution-data-viewer [items]="filled(s) ? dagMergedInput : []" />
                    </div>
                  }
                  @case ('tenant-status') {
                    <dl
                      class="grid max-w-xl grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs"
                      data-testid="tenant-status"
                    >
                      <dt class="text-[var(--el-text-muted)]">
                        {{ 'LAB.TENANT.TENANT' | translate }}
                      </dt>
                      <dd class="font-mono">{{ filled(s) ? tenantId : '—' }}</dd>
                      <dt class="text-[var(--el-text-muted)]">
                        {{ 'LAB.TENANT.NAMESPACE' | translate }}
                      </dt>
                      <dd class="font-mono">{{ filled(s) ? defaultNamespace : '—' }}</dd>
                      <dt class="text-[var(--el-text-muted)]">
                        {{ 'LAB.TENANT.SCHEMA' | translate }}
                      </dt>
                      <dd>
                        @for (row of filled(s) ? dbRenames : []; track row[0]) {
                          <div class="font-mono">
                            <span class="text-[var(--el-text-muted)] line-through">{{
                              row[0]
                            }}</span>
                            → {{ row[1] }}
                          </div>
                        } @empty {
                          <span class="text-[var(--el-text-muted)]">{{
                            'LAB.TENANT.EMPTY' | translate
                          }}</span>
                        }
                      </dd>
                    </dl>
                  }
                  @case ('api-v3-probe') {
                    <els-api-probe />
                  }
                  @case ('agent-worktree-v3') {
                    <div class="flex flex-col gap-3 text-xs" data-testid="agent-worktree-v3">
                      <dl class="grid max-w-2xl grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                        <dt class="text-[var(--el-text-muted)]">
                          {{ 'LAB.WORKTREE_V3.WORKFLOW_BRANCH' | translate }}
                        </dt>
                        <dd class="font-mono text-[var(--el-text)]">
                          {{ filled(s) ? worktreeSample.workflowBranch : '—' }}
                        </dd>
                        <dt class="text-[var(--el-text-muted)]">
                          {{ 'LAB.WORKTREE_V3.NODE_BRANCH' | translate }}
                        </dt>
                        <dd class="font-mono text-[var(--el-text)]">
                          {{ filled(s) ? worktreeSample.nodeBranch : '—' }}
                        </dd>
                        <dt class="text-[var(--el-text-muted)]">
                          {{ 'LAB.WORKTREE_V3.ALLOWLIST' | translate }}
                        </dt>
                        <dd class="flex flex-wrap gap-1">
                          @for (glob of filled(s) ? worktreeAllowlist : []; track glob) {
                            <span
                              class="rounded border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-1.5 py-0.5 font-mono text-[11px]"
                            >
                              {{ glob }}
                            </span>
                          } @empty {
                            <span class="text-[var(--el-text-muted)]">{{
                              'LAB.WORKTREE_V3.EMPTY' | translate
                            }}</span>
                          }
                        </dd>
                      </dl>

                      <div>
                        <div class="mb-1 text-[var(--el-text-muted)]">
                          {{ 'LAB.WORKTREE_V3.DIFF' | translate }}
                        </div>
                        <ul class="flex max-w-2xl flex-col gap-1 font-mono text-[11px]">
                          @for (f of filled(s) ? worktreeDiffFiles : []; track f.path) {
                            <li
                              class="flex items-center justify-between gap-2 rounded border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1"
                            >
                              <span class="truncate">{{ f.path }}</span>
                              <span
                                class="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                                [class]="
                                  f.outsideAllowlist
                                    ? 'border border-[var(--el-demo)] text-[var(--el-demo)]'
                                    : 'border border-[var(--el-success)] text-[var(--el-success)]'
                                "
                              >
                                +{{ f.additions }} −{{ f.deletions }} ·
                                {{
                                  (f.outsideAllowlist
                                    ? 'LAB.WORKTREE_V3.OUTSIDE'
                                    : 'LAB.WORKTREE_V3.ALLOWED'
                                  ) | translate
                                }}
                              </span>
                            </li>
                          } @empty {
                            <li class="text-[var(--el-text-muted)]">
                              {{ 'LAB.WORKTREE_V3.EMPTY' | translate }}
                            </li>
                          }
                        </ul>
                      </div>
                    </div>
                  }
                  @case ('user-input-card') {
                    <div class="max-w-md">
                      <els-user-input-card [request]="userInput" />
                    </div>
                  }
                  @case ('cli-orchestrators') {
                    <div class="flex flex-wrap gap-6" data-testid="lab-cli-orchestrators">
                      <div class="h-[40rem] w-[420px] border border-[var(--el-border)]">
                        <els-chat-panel
                          variant="phone"
                          [thread]="filled(s) ? geminiThread : null"
                        />
                      </div>
                      <div class="w-[720px] border border-[var(--el-border)] p-3">
                        <els-cli-agents-tab />
                      </div>
                    </div>
                  }
                  @case ('subagent-instructions') {
                    <els-lab-subagent-instructions />
                  }
                }
              </div>
            </article>
          } @empty {
            <p class="text-xs text-[var(--el-text-muted)]">{{ 'LAB.EMPTY' | translate }}</p>
          }
        }
      </section>
    </div>
  `,
})
export class LabPageComponent implements OnDestroy {
  private readonly route = inject(ActivatedRoute);
  readonly mock = inject(MockBackend, { optional: true });

  private readonly params = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });

  readonly states = LAB_STATES;
  readonly tickets = [...new Set(LAB_SECTIONS.map((s) => s.ticket))].sort();
  readonly ticket = computed(() => this.params().get('ticket'));
  readonly sectionId = computed(() => this.params().get('section'));
  readonly state = computed(() => parseLabState(this.params().get('state')));

  readonly ticketSections = computed(() => {
    const ticket = this.ticket();
    return LAB_SECTIONS.filter((s) => ticket === null || s.ticket === ticket);
  });
  readonly visibleSections = computed(() => {
    const id = this.sectionId();
    return this.ticketSections().filter((s) => id === null || s.id === id);
  });

  /** Перемонтирование секций при смене состояния: сценарий mock-API ставится до их создания. */
  readonly renderKey = computed(
    () => `${this.state()}|${this.ticket() ?? ''}|${this.sectionId() ?? ''}`,
  );
  readonly applied = signal<string | null>(null);

  readonly workflowId = WORKFLOW_ID;
  readonly runId = RUN_ID;
  readonly graph = WORKFLOW_GRAPH;
  readonly emptyGraph = EMPTY_GRAPH;
  readonly runProgress = RUN_PROGRESS;
  readonly catalog = NODE_CATALOG;
  readonly triggers = byKind('TRIGGER');
  readonly actions = byKind('ACTION');
  readonly destinations = byKind('DESTINATION');
  readonly folders = FOLDER_TREE;
  readonly configSchema = CONFIG_SCHEMA;
  readonly chatThread = MOCK_CHAT_THREADS[0] ?? null;
  readonly streamThread = MOCK_STREAM_THREAD;
  /** V3-11c: тред с выбранным Gemini CLI — «Отдать CLI-оркестратору» уходит ему. */
  readonly geminiThread = this.chatThread
    ? { ...this.chatThread, target: { type: 'cli' as const, agent: 'gemini_cli' as const } }
    : null;
  readonly userInput = MOCK_USER_INPUT;
  readonly executionItems = EXECUTION_ITEMS;
  /** V3-14: If → две ветки → Merge, порты из манифестов `flow.*.action`. */
  readonly flowGraph = FLOW_GRAPH;
  readonly flowCatalog = FLOW_CATALOG;
  readonly flowPortCounts = FLOW_PORT_COUNTS;
  /** V3-13: fan-out/fan-in одного root item — шаги, items по портам, неактивная ветка. */
  readonly dagSteps: { node: string; status: string; ports: [string, number][] }[] = [
    { node: 'local.folder.trigger', status: 'SUCCEEDED', ports: [['main', 1]] },
    {
      node: 'flow.if.action',
      status: 'SUCCEEDED',
      ports: [
        ['true', 1],
        ['false', 0],
      ],
    },
    { node: 'image.grayscale.action', status: 'SUCCEEDED', ports: [['main', 1]] },
    { node: 'llm.transform.action', status: 'SUCCEEDED', ports: [['main', 1]] },
    { node: 'telegram.send.destination', status: 'SKIPPED', ports: [] },
    { node: 'gdrive.folder.destination', status: 'SUCCEEDED', ports: [['delivered', 2]] },
  ];
  readonly dagMergedInput = EXECUTION_ITEMS.slice(0, 2);
  readonly nodeCards = NODE_CARDS;
  readonly triggerCards = TRIGGER_V3_CARDS;
  readonly webhookInfo = MOCK_WEBHOOK_INFO;
  /** V3-17: три бюджета — порог (сутки), норма (сессия), исчерпан (задача). */
  readonly labBudgets = MOCK_TOKEN_BUDGETS;
  readonly labHotBudget = hottestBudget(MOCK_TOKEN_BUDGETS);

  readonly quickJsSampleResult: SandboxEvalResponse = {
    ok: true,
    items: [{ json: { file: 'photo.jpg', sizeKb: 840, processedAt: '2026-12-03T10:00:00.000Z' } }],
    logs: ['processed 1 item in QuickJS WASM (64 MB / 15s limit)'],
    durationMs: 11,
  };
  readonly tenantId = DEFAULT_TENANT_ID;
  readonly defaultNamespace = DEFAULT_NAMESPACE;
  /** V3-12: Queue Mode — 2 живых воркера / падение воркеров (жёлтый degraded). */
  readonly workersHealthy: WorkersHealth = { status: 'ok', alive: 2, busy: 1, role: 'main' };
  readonly workersDegraded: WorkersHealth = {
    status: 'degraded',
    message: 'нет живых воркеров workflow_runs',
    alive: 0,
    busy: 0,
    role: 'main',
  };
  /** V3-05: переименования миграции `v3_domain_rename` (spec §8.1). */
  readonly dbRenames: ReadonlyArray<readonly [string, string]> = [
    ['routines', 'workflows'],
    ['routine_versions', 'workflow_versions'],
    ['element_definitions', 'node_definitions'],
    ['element_states', 'node_states'],
    ['payload_snapshots', 'execution_snapshots'],
    ['triggers', 'trigger_states'],
    ['runs', 'workflow_runs'],
    ['run_items', 'workflow_run_items'],
    ['run_steps', 'workflow_run_steps'],
  ];
  /** V3-08: ветки, allowlist и предпросмотр диффа worktree V3. */
  readonly worktreeAllowlist = AGENT_V3_PATH_ALLOWLIST;
  readonly worktreeSample = {
    workflowBranch: agentBranchName('WORKFLOW', 'bw-photos'),
    nodeBranch: agentBranchName('NODE', 'image.grayscale.action'),
  };
  readonly worktreeDiffFiles: readonly DiffFile[] = [
    {
      path: 'apps/server/src/nodes/actions/image.grayscale.action/handler.ts',
      status: 'added',
      additions: 48,
      deletions: 0,
      outsideAllowlist: false,
    },
    {
      path: '.claude/skills/workflows/bw-photos/SKILL.md',
      status: 'added',
      additions: 22,
      deletions: 0,
      outsideAllowlist: false,
    },
    {
      path: 'apps/server/src/app/app.module.ts',
      status: 'modified',
      additions: 2,
      deletions: 0,
      outsideAllowlist: true,
    },
  ];
  readonly buttonClass =
    'rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1 hover:border-[var(--el-accent)]';

  constructor() {
    effect(() => {
      const key = this.renderKey();
      this.mock?.scenario.set(this.state());
      this.applied.set(key);
    });
  }

  ngOnDestroy(): void {
    this.mock?.scenario.set('populated');
  }

  sectionKey(id: string): string {
    return labSectionKey(id);
  }

  stateFor(section: LabSection): LabState {
    return effectiveLabState(section, this.state(), this.mock !== null);
  }

  filled(section: LabSection): boolean {
    return this.stateFor(section) === 'populated';
  }

  topBarStatus(state: LabState): 'active' | 'restarting' | 'offline' {
    if (state === 'loading') return 'restarting';
    if (state === 'error') return 'offline';
    return 'active';
  }

  simulateRun(backend: MockBackend): void {
    backend.startRun(WORKFLOW_ID);
  }

  setCore(backend: MockBackend, status: 'active' | 'degraded'): void {
    backend.emit('core.status', { status, components: MOCK_HEALTH.components });
  }

  chipClass(active: boolean): string {
    return `rounded-full border px-2 py-0.5 no-underline ${
      active
        ? 'border-[var(--el-accent)] bg-[rgba(47,129,247,0.14)] text-[var(--el-text)]'
        : 'border-[var(--el-border)] text-[var(--el-text-muted)] hover:text-[var(--el-text)]'
    }`;
  }

  linkClass(active: boolean): string {
    return `block rounded-[var(--el-radius)] px-2 py-1 no-underline ${
      active
        ? 'bg-[rgba(47,129,247,0.14)] text-[var(--el-text)]'
        : 'text-[var(--el-text-muted)] hover:text-[var(--el-text)]'
    }`;
  }
}
