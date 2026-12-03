import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import type { ChatThread, NodeCatalogItem } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from './core/api.service';
import { RealtimeService } from './core/realtime.service';
import { ShellStoreService } from './core/shell-store.service';
import { DialogsService } from './dialogs/dialogs.service';
import { ChatPanelComponent } from './features/chat/chat-panel.component';
import { WorkflowTreeComponent } from './layout/workflow-tree/workflow-tree.component';
import { TopBarComponent } from './layout/top-bar/top-bar.component';
import { apiErrorMessage } from './core/api-error';

/** Корневая оболочка elsync: верхняя панель, дерево сценариев, рабочая область и выдвижной Чат проекта (§14.2). */
@Component({
  selector: 'els-root',
  imports: [
    RouterOutlet,
    TranslatePipe,
    TopBarComponent,
    WorkflowTreeComponent,
    ChatPanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="shell flex h-screen flex-col overflow-hidden bg-[var(--el-bg-canvas)] text-[var(--el-text)]"
    >
      <a href="#main-content" class="skip-link visually-hidden">
        {{ 'APP.SKIP_TO_MAIN' | translate }}
      </a>

      @if (realtime.restarting(); as restartInfo) {
        <div
          role="alert"
          class="border-b border-[var(--el-demo)] bg-[rgba(210,153,34,0.18)] px-4 py-2 text-center text-xs font-medium text-[var(--el-demo)]"
        >
          {{ 'APP.RESTART_BANNER' | translate: { etaSec: restartInfo.etaSec } }}
        </div>
      }

      <els-top-bar
        [coreStatus]="store.coreStatus()"
        [tenantId]="store.tenantId()"
        [activeWorkflowId]="store.activeWorkflowId()"
        [triggers]="store.triggers()"
        [actions]="store.actions()"
        [destinations]="store.destinations()"
        [openAlertsCount]="store.openAlertsCount()"
        [chatDrawerOpen]="store.chatDrawerOpen()"
        (exportCurrent)="onExportCurrent()"
        (importWorkflow)="dialogs.openImportWorkflow()"
        (selectNode)="onNodeSelected($event)"
        (addNode)="dialogs.openAddNode()"
        (toggleChatDrawer)="store.toggleChatDrawer()"
      />

      <div class="flex flex-1 min-h-0 overflow-hidden">
        <aside
          [attr.aria-label]="'TREE.SIDEBAR_LABEL' | translate"
          class="w-64 shrink-0 border-r border-[var(--el-border)] bg-[var(--el-bg-surface)]"
        >
          <els-workflow-tree
            [folders]="store.folders()"
            [selectedWorkflowId]="store.activeWorkflowId()"
            (selectWorkflow)="onSelectWorkflow($event)"
            (createFolder)="dialogs.openCreateFolder()"
            (openCatalog)="dialogs.openCatalog()"
            (createWorkflow)="dialogs.openCreateWorkflow()"
            (renameWorkflow)="dialogs.openRenameWorkflow($event.id, $event.name)"
            (archiveWorkflow)="onArchiveWorkflow($event)"
            (exportWorkflow)="exportWorkflowById($event)"
          />
        </aside>

        <main id="main-content" tabindex="-1" class="relative flex-1 min-w-0 overflow-hidden">
          <router-outlet />

          @if (store.chatDrawerOpen()) {
            <aside
              [attr.aria-label]="'CHAT.TITLE' | translate"
              class="absolute inset-y-0 right-0 z-20 w-96 max-w-full border-l border-[var(--el-border)] bg-[var(--el-bg-surface)] shadow-2xl"
              data-testid="chat-drawer"
            >
              @defer {
                <els-chat-panel
                  [thread]="drawerThread()"
                  [closable]="true"
                  (closed)="store.toggleChatDrawer(false)"
                  (threadCreated)="drawerThread.set($event)"
                  (threadUpdated)="drawerThread.set($event)"
                />
              }
            </aside>
          }
        </main>
      </div>

      @if (store.toastMessage(); as toast) {
        <div
          role="status"
          aria-live="polite"
          class="fixed bottom-4 right-4 z-50 rounded-[var(--el-radius)] border px-3 py-2 text-xs shadow-lg"
          [class]="
            toast.kind === 'error'
              ? 'border-[var(--el-danger)] bg-[var(--el-bg-overlay)] text-[var(--el-danger)]'
              : 'border-[var(--el-border)] bg-[var(--el-bg-overlay)] text-[var(--el-text)]'
          "
        >
          {{ toast.text }}
        </div>
      }
    </div>
  `,
})
export class App {
  readonly store = inject(ShellStoreService);
  readonly realtime = inject(RealtimeService);
  readonly dialogs = inject(DialogsService);
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  private readonly doc = inject(DOCUMENT);

  private readonly topBar = viewChild(TopBarComponent);
  readonly drawerThread = signal<ChatThread | null>(null);

  constructor() {
    this.store.init();
  }

  @HostListener('document:keydown', ['$event'])
  onGlobalKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      this.dialogs.openCreateWorkflow();
    } else if (event.key === '/') {
      event.preventDefault();
      this.topBar()?.focusNodeSearch();
    }
  }

  onSelectWorkflow(workflowId: string): void {
    void this.router.navigate(['/workflows', workflowId]);
  }

  onNodeSelected(item: NodeCatalogItem): void {
    void this.dialogs.addNodeToDraftOrInspect(item);
  }

  async onExportCurrent(): Promise<void> {
    const id = this.store.activeWorkflowId();
    if (!id) return;
    await this.exportWorkflowById(id);
  }

  async exportWorkflowById(workflowId: string): Promise<void> {
    try {
      const bundle = await this.store.exportWorkflowBundle(workflowId);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = this.doc.createElement('a');
      anchor.href = url;
      anchor.download = `${bundle.workflow.slug}.elsync.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      this.store.notify(this.translate.instant('COMMON.EXPORT_SUCCESS'));
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }

  async onArchiveWorkflow(workflowId: string): Promise<void> {
    try {
      await this.api.archiveWorkflow(workflowId);
      await this.store.refreshTree();
      if (this.store.activeWorkflowId() === workflowId) {
        await this.store.loadWorkflow(workflowId);
      }
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }
}
