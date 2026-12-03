import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type {
  ElementCatalogItem,
  ElementKind,
  FolderTreeNode,
  HealthResponse,
  RoutineDetail,
  RoutineExport,
  RoutineImportRequest,
  RoutineImportResponse,
} from '@elsync/shared';
import { ApiService } from './api.service';
import { RealtimeService } from './realtime.service';

export type CoreUiStatus = 'active' | 'degraded' | 'restarting' | 'offline';

/** Состояние оболочки: статус ядра, дерево папок/рутин, каталог элементов и счётчик алертов. */
@Injectable({ providedIn: 'root' })
export class ShellStoreService {
  private readonly api = inject(ApiService);
  private readonly realtime = inject(RealtimeService);
  private readonly destroyRef = inject(DestroyRef);

  private initialized = false;

  readonly coreStatus = signal<CoreUiStatus>('offline');
  /** Tenant из конверта realtime-событий (V3-05: `owner`). */
  readonly tenantId = signal<string | null>(null);
  readonly health = signal<HealthResponse | null>(null);
  readonly folders = signal<FolderTreeNode[]>([]);
  readonly elements = signal<ElementCatalogItem[]>([]);
  readonly openAlertsCount = signal(0);
  readonly activeRoutineId = signal<string | null>(null);
  readonly activeRoutineDetail = signal<RoutineDetail | null>(null);
  readonly chatDrawerOpen = signal(false);
  readonly toastMessage = signal<{ text: string; kind: 'info' | 'error' } | null>(null);

  readonly sources = computed(() => this.elementsByKind('SOURCE'));
  readonly manipulators = computed(() => this.elementsByKind('MANIPULATOR'));
  readonly receivers = computed(() => this.elementsByKind('RECEIVER'));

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
          this.health.set({ ...prev, components: statusEvent.components });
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
      .on('routine.updated')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((ev) => {
        void this.refreshTree();
        if (this.activeRoutineId() === ev.routineId) {
          void this.loadRoutine(ev.routineId);
        }
      });

    void this.refreshAll();
  }

  async refreshAll(): Promise<void> {
    await Promise.allSettled([
      this.refreshHealth(),
      this.refreshMe(),
      this.refreshTree(),
      this.refreshElements(),
      this.refreshOpenAlerts(),
    ]);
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

  async refreshElements(): Promise<void> {
    try {
      const list = await this.api.listElements();
      this.elements.set(list);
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

  async loadRoutine(routineId: string | null): Promise<RoutineDetail | null> {
    this.activeRoutineId.set(routineId);
    if (!routineId) {
      this.activeRoutineDetail.set(null);
      return null;
    }
    const detail = await this.api.getRoutine(routineId);
    if (this.activeRoutineId() === routineId) {
      this.activeRoutineDetail.set(detail);
    }
    return detail;
  }

  async exportRoutineBundle(routineId: string): Promise<RoutineExport> {
    try {
      return await this.api.exportRoutine(routineId);
    } catch (error) {
      const detail = this.activeRoutineDetail();
      if (detail && detail.routine.id === routineId) {
        const version = detail.draftVersion ?? detail.publishedVersion;
        if (version) {
          const seen = new Map<string, { key: string; version: string }>();
          for (const node of version.graph.nodes) {
            seen.set(`${node.elementKey}@${node.elementVersion}`, {
              key: node.elementKey,
              version: node.elementVersion,
            });
          }
          return {
            format: 'elsync.routine',
            formatVersion: 1,
            exportedAt: new Date().toISOString(),
            routine: {
              name: detail.routine.name,
              slug: detail.routine.slug,
              ...(detail.routine.description !== undefined && {
                description: detail.routine.description,
              }),
              executionMode: detail.routine.executionMode,
              concurrency: detail.routine.concurrency,
              priority: detail.routine.priority,
            },
            graph: version.graph,
            elements: [...seen.values()],
          };
        }
      }
      throw error;
    }
  }

  async importRoutineBundle(req: RoutineImportRequest): Promise<RoutineImportResponse> {
    const res = await this.api.importRoutine(req);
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

  private elementsByKind(kind: ElementKind): ElementCatalogItem[] {
    return this.elements().filter((item) => item.manifest.kind === kind);
  }
}
