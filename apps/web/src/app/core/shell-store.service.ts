import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type {
  ChatScopeTypeV3,
  FolderTreeNode,
  HealthResponse,
  NodeCatalogItem,
  NodeKind,
  TokenBudgetLevel,
  TokenBudgetStatus,
  UsageSummaryResponse,
  WorkflowDetail,
  WorkflowExport,
  WorkflowImportRequest,
  WorkflowImportResponse,
} from '@elsync/shared';
import { TranslateService } from '@ngx-translate/core';
import { ApiService } from './api.service';
import { RealtimeService } from './realtime.service';

export type CoreUiStatus = 'active' | 'degraded' | 'restarting' | 'offline';

/**
 * Контекст пульта (§16.2): область Read-Only разговора. Живёт только в UI — тело
 * `POST /chat/threads` до V3-18 строгое V2 (`routineId`), `scopeType` туда не отправляется.
 */
export interface ConsoleContext {
  scopeType: ChatScopeTypeV3;
  workflowId?: string;
  nodeId?: string;
}

/** Сценарий для выбора контекста пульта (плоский список из дерева папок). */
export interface WorkflowOption {
  id: string;
  name: string;
}

/** Узел выбранного сценария для контекста `NODE`. */
export interface ContextNodeOption {
  id: string;
  label: string;
}

/** Самый «горячий» бюджет (максимальная доля расхода) для индикатора строки статуса (V3-17). */
export interface TokenBudgetHeadline {
  scope: TokenBudgetStatus['budget']['scope'];
  ratio: number;
  level: TokenBudgetLevel;
}

/** Слот строки статуса: расход с начала месяца + порог ближайшего бюджета (V3-17). */
export interface TokenBudgetView {
  tokens: number;
  costUsd: number | null;
  budget?: TokenBudgetHeadline | null;
}

/** Бюджет с максимальной долей расхода; без бюджетов — null. */
export function hottestBudget(list: readonly TokenBudgetStatus[]): TokenBudgetHeadline | null {
  let best: TokenBudgetStatus | null = null;
  for (const item of list) {
    if (!best || item.ratio > best.ratio) best = item;
  }
  return best ? { scope: best.budget.scope, ratio: best.ratio, level: best.level } : null;
}

/** Начало текущего месяца (UTC) — окно сводки расходов в строке статуса. */
export function monthStartIso(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

function flattenWorkflows(nodes: FolderTreeNode[]): WorkflowOption[] {
  return nodes.flatMap((folder) => [
    ...(folder.workflows ?? folder.routines).map((w) => ({ id: w.id, name: w.name })),
    ...flattenWorkflows(folder.children),
  ]);
}

/** Состояние оболочки: статус ядра, дерево папок/сценариев, каталог узлов и счётчик алертов. */
@Injectable({ providedIn: 'root' })
export class ShellStoreService {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  private initialized = false;

  readonly coreStatus = signal<CoreUiStatus>('offline');
  /** Tenant из конверта realtime-событий (V3-05: `owner`). */
  readonly tenantId = signal<string | null>(null);
  readonly health = signal<HealthResponse | null>(null);
  readonly folders = signal<FolderTreeNode[]>([]);
  readonly nodes = signal<NodeCatalogItem[]>([]);
  readonly openAlertsCount = signal(0);
  readonly devicesCount = signal(0);
  readonly activeWorkflowId = signal<string | null>(null);
  readonly activeWorkflowDetail = signal<WorkflowDetail | null>(null);
  readonly chatDrawerOpen = signal(false);
  /** V3-09: контекст пульта PROJECT | WORKFLOW | NODE. */
  readonly consoleContext = signal<ConsoleContext>({ scopeType: 'PROJECT' });
  readonly contextNodes = signal<ContextNodeOption[]>([]);
  /** V3-09: подпись активной модели/агента пульта (индикатор строки статуса). */
  readonly activeModelLabel = signal<string | null>(null);
  readonly usage = signal<UsageSummaryResponse | null>(null);
  /** V3-17: бюджеты токенов с фактом расхода (`GET /token-budgets`). */
  readonly tokenBudgets = signal<TokenBudgetStatus[]>([]);
  readonly toastMessage = signal<{ text: string; kind: 'info' | 'error' } | null>(null);

  /** V3-12: Queue Mode — живые воркеры и роль процесса (из health / `core.status`). */
  readonly workers = computed(() => this.health()?.components.workers ?? null);
  readonly processRole = computed(() => this.health()?.processRole ?? null);
  readonly triggers = computed(() => this.nodesByKind('TRIGGER'));
  readonly actions = computed(() => this.nodesByKind('ACTION'));
  readonly destinations = computed(() => this.nodesByKind('DESTINATION'));
  readonly workflowOptions = computed(() => flattenWorkflows(this.folders()));
  readonly tokenBudget = computed<TokenBudgetView | null>(() => {
    const u = this.usage();
    if (!u) return null;
    const n = (v: number | undefined): number => (typeof v === 'number' ? v : 0);
    return {
      tokens:
        n(u.totalInputTokens) +
        n(u.totalOutputTokens) +
        n(u.totalCacheReadTokens) +
        n(u.totalCacheWriteTokens),
      costUsd: typeof u.totalCostUsd === 'number' ? u.totalCostUsd : null,
      budget: hottestBudget(this.tokenBudgets()),
    };
  });

  init(): void {
    if (this.initialized) return;
    this.initialized = true;

    this.realtime.connect();

    this.realtime
      .onEnvelope('core.status')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((envelope) => {
        const statusEvent = envelope.data;
        this.tenantId.set(envelope.tenantId);
        this.coreStatus.set(statusEvent.status);
        const prev = this.health();
        if (prev) {
          this.health.set({
            ...prev,
            ...(statusEvent.processRole && { processRole: statusEvent.processRole }),
            components: statusEvent.components,
          });
        }
      });

    this.realtime
      .on('tree.changed')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        void this.refreshTree();
      });

    this.realtime
      .on('alert.created')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        void this.refreshOpenAlerts();
      });

    this.realtime
      .on('alert.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        void this.refreshOpenAlerts();
      });

    this.realtime
      .on('workflow.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        void this.refreshTree();
        if (this.activeWorkflowId() === ev.workflowId) {
          void this.loadWorkflow(ev.workflowId);
        }
      });

    // V3-17: расход и пороги обновляются после каждого вызова модели и на событиях бюджета.
    this.realtime
      .on('usage.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        void this.refreshUsage();
      });

    for (const type of ['budget.warning', 'budget.exceeded'] as const) {
      this.realtime
        .on(type)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((ev) => {
          const key = type === 'budget.warning' ? 'BUDGET.TOAST_WARNING' : 'BUDGET.TOAST_EXCEEDED';
          this.notify(
            this.translate.instant(key, {
              scope: this.translate.instant('BUDGET.SCOPE.' + ev.scope),
              percent: Math.round(ev.ratio * 100),
              action: this.translate.instant('BUDGET.EVENT_ACTION.' + ev.action),
            }) as string,
            type === 'budget.exceeded' ? 'error' : 'info',
          );
          void this.refreshUsage();
        });
    }

    void this.refreshAll();
  }

  async refreshAll(): Promise<void> {
    await Promise.allSettled([
      this.refreshHealth(),
      this.refreshMe(),
      this.refreshTree(),
      this.refreshNodes(),
      this.refreshOpenAlerts(),
      this.refreshDevices(),
      this.refreshUsage(),
    ]);
  }

  /** Слот бюджета токенов: расходы с начала месяца (`GET /usage/summary`) + бюджеты (V3-17). */
  async refreshUsage(): Promise<void> {
    const [summary, budgets] = await Promise.allSettled([
      this.api.getUsageSummary({ from: monthStartIso() }),
      this.api.listTokenBudgets(),
    ]);
    // Неполный ответ (старый сервер/мок) — слот просто скрыт, оболочка не падает.
    if (summary.status === 'fulfilled') {
      const value = summary.value;
      this.usage.set(typeof value?.totalInputTokens === 'number' ? value : null);
    }
    if (budgets.status === 'fulfilled' && Array.isArray(budgets.value)) {
      this.tokenBudgets.set(budgets.value);
    }
  }

  /**
   * Смена контекста пульта. Для WORKFLOW/NODE подгружаются узлы сценария (выбор узла);
   * активный сценарий холста (`activeWorkflowId`) не трогаем.
   */
  async setConsoleContext(next: ConsoleContext): Promise<void> {
    const ctx: ConsoleContext =
      next.scopeType === 'PROJECT'
        ? { scopeType: 'PROJECT' }
        : {
            scopeType: next.scopeType,
            ...(next.workflowId && { workflowId: next.workflowId }),
            ...(next.scopeType === 'NODE' && next.nodeId && { nodeId: next.nodeId }),
          };
    const prevWorkflow = this.consoleContext().workflowId;
    this.consoleContext.set(ctx);
    if (!ctx.workflowId) {
      this.contextNodes.set([]);
      return;
    }
    if (ctx.workflowId === prevWorkflow && this.contextNodes().length > 0) return;
    try {
      const detail = await this.api.getWorkflow(ctx.workflowId);
      const version = detail.draftVersion ?? detail.publishedVersion;
      if (this.consoleContext().workflowId !== ctx.workflowId) return;
      this.contextNodes.set(
        (version?.graph.nodes ?? []).map((n) => ({ id: n.id, label: n.label })),
      );
    } catch {
      this.contextNodes.set([]);
    }
  }

  /** V3-05: tenant для бейджа верхней панели; ошибка `/me` не мешает оболочке. */
  async refreshMe(): Promise<void> {
    try {
      const me = await this.api.getMe();
      if (typeof me?.tenantId === 'string') this.tenantId.set(me.tenantId);
    } catch {
      // tenant уточнится из конверта `core.status`
    }
  }

  async refreshHealth(): Promise<void> {
    try {
      const h = await this.api.getHealth();
      this.health.set(h);
      this.coreStatus.set(h.publishing ? 'restarting' : h.status === 'ok' ? 'active' : 'degraded');
    } catch {
      this.coreStatus.set('offline');
    }
  }

  async refreshTree(): Promise<void> {
    try {
      const tree = await this.api.getFolderTree();
      this.folders.set(tree);
    } catch {
      // сохраняем текущее дерево при сетевой ошибке
    }
  }

  async refreshNodes(): Promise<void> {
    try {
      const list = await this.api.listNodes();
      this.nodes.set(list);
    } catch {
      // игнорируем при недоступности сервера
    }
  }

  async refreshOpenAlerts(): Promise<void> {
    try {
      const open = await this.api.listAlerts('OPEN');
      this.openAlertsCount.set(open.length);
    } catch {
      // игнорируем при недоступности сервера
    }
  }

  async refreshDevices(): Promise<void> {
    try {
      const devices = await this.api.listDevices();
      this.devicesCount.set(devices.length);
    } catch {
      // игнорируем при недоступности сервера
    }
  }

  async loadWorkflow(workflowId: string | null): Promise<WorkflowDetail | null> {
    this.activeWorkflowId.set(workflowId);
    if (!workflowId) {
      this.activeWorkflowDetail.set(null);
      return null;
    }
    const detail = await this.api.getWorkflow(workflowId);
    if (this.activeWorkflowId() === workflowId) {
      this.activeWorkflowDetail.set(detail);
    }
    return detail;
  }

  async exportWorkflowBundle(workflowId: string): Promise<WorkflowExport> {
    try {
      return await this.api.exportWorkflow(workflowId);
    } catch (error) {
      const detail = this.activeWorkflowDetail();
      if (detail && detail.workflow.id === workflowId) {
        const version = detail.draftVersion ?? detail.publishedVersion;
        if (version) {
          const seen = new Map<string, { key: string; version: string }>();
          for (const node of version.graph.nodes) {
            seen.set(`${node.nodeType}@${node.nodeVersion}`, {
              key: node.nodeType,
              version: node.nodeVersion,
            });
          }
          return {
            format: 'elsync.workflow',
            formatVersion: 2,
            exportedAt: new Date().toISOString(),
            workflow: {
              name: detail.workflow.name,
              slug: detail.workflow.slug,
              ...(detail.workflow.description !== undefined && {
                description: detail.workflow.description,
              }),
              executionMode: detail.workflow.executionMode,
              concurrency: detail.workflow.concurrency,
              priority: detail.workflow.priority,
            },
            graph: version.graph,
            nodes: [...seen.values()],
          };
        }
      }
      throw error;
    }
  }

  async importWorkflowBundle(req: WorkflowImportRequest): Promise<WorkflowImportResponse> {
    const res = await this.api.importWorkflow(req);
    await this.refreshTree();
    return res;
  }

  notify(text: string, kind: 'info' | 'error' = 'info'): void {
    this.toastMessage.set({ text, kind });
    setTimeout(() => {
      if (this.toastMessage()?.text === text) {
        this.toastMessage.set(null);
      }
    }, 3500);
  }

  toggleChatDrawer(open?: boolean): void {
    this.chatDrawerOpen.set(open ?? !this.chatDrawerOpen());
  }

  private nodesByKind(kind: NodeKind): NodeCatalogItem[] {
    return this.nodes().filter((item) => item.manifest.kind === kind);
  }
}
