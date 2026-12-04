import { Injectable, Injector, inject } from '@angular/core';
import type { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import type { FolderTreeNode, GraphNodeV3, NodeCatalogItem } from '@elsync/shared';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../core/api.service';
import { apiErrorMessage } from '../core/api-error';
import { I18nService } from '../core/i18n.service';
import { ShellStoreService } from '../core/shell-store.service';
import type { AddNodeDialogData } from './add-node-dialog.component';
import type { ConfirmDeleteDialogData } from './confirm-delete-dialog.component';
import type { CreateWorkflowDialogData } from './create-workflow-dialog.component';

function countSubtreeItems(folder: FolderTreeNode): {
  childFolders: number;
  workflows: number;
  workflowIds: Set<string>;
} {
  const workflowIds = new Set<string>();
  let childFolders = 0;
  let workflows = 0;
  const walk = (node: FolderTreeNode, isRoot: boolean): void => {
    if (!isRoot) childFolders += 1;
    const own = node.workflows ?? node.routines;
    workflows += own.length;
    for (const w of own) workflowIds.add(w.id);
    for (const child of node.children) walk(child, false);
  };
  walk(folder, true);
  return { childFolders, workflows, workflowIds };
}

/** Координация диалогов оболочки на базе Material MDC с ленивой загрузкой компонентов и MatDialog. */
@Injectable({ providedIn: 'root' })
export class DialogsService {
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly i18n = inject(I18nService);
  private readonly translate = inject(TranslateService);

  private async getDialog(): Promise<MatDialog> {
    const { MatDialog } = await import('@angular/material/dialog');
    return this.injector.get(MatDialog);
  }

  async openCreateFolder(): Promise<void> {
    const [dialog, { CreateFolderDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./create-folder-dialog.component'),
    ]);
    dialog.open(CreateFolderDialogComponent, { width: '400px' });
  }

  async openCreateWorkflow(data?: CreateWorkflowDialogData): Promise<void> {
    const [dialog, { CreateWorkflowDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./create-workflow-dialog.component'),
    ]);
    dialog.open(CreateWorkflowDialogComponent, {
      width: '460px',
      data: data ?? null,
    });
  }

  async openRenameWorkflow(id: string, name: string): Promise<void> {
    const [dialog, { RenameWorkflowDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./rename-workflow-dialog.component'),
    ]);
    dialog.open(RenameWorkflowDialogComponent, {
      width: '400px',
      data: { id, name },
    });
  }

  async confirmDeleteWorkflow(id: string, name: string): Promise<boolean> {
    return this.openConfirmDelete({
      title: this.translate.instant('DIALOGS.DELETE_WORKFLOW_TITLE') as string,
      body: this.translate.instant('DIALOGS.DELETE_WORKFLOW_BODY', { name }) as string,
      confirmLabel: this.translate.instant('DIALOGS.DELETE_CONFIRM_ACTION') as string,
      perform: async () => {
        await this.api.deleteWorkflow(id);
        await this.cleanupDeletedWorkflows(new Set([id]));
        this.store.notify(this.translate.instant('DIALOGS.DELETE_WORKFLOW_DONE', { name }));
      },
    });
  }

  async confirmDeleteFolder(folder: FolderTreeNode): Promise<boolean> {
    const { childFolders, workflows, workflowIds } = countSubtreeItems(folder);
    const hasNested = childFolders > 0 || workflows > 0;
    const body = hasNested
      ? (this.translate.instant('DIALOGS.DELETE_FOLDER_CASCADE_BODY', {
          name: folder.name,
          folders: childFolders,
          workflows,
        }) as string)
      : (this.translate.instant('DIALOGS.DELETE_FOLDER_EMPTY_BODY', {
          name: folder.name,
        }) as string);

    return this.openConfirmDelete({
      title: this.translate.instant('DIALOGS.DELETE_FOLDER_TITLE') as string,
      body,
      confirmLabel: this.translate.instant('DIALOGS.DELETE_CONFIRM_ACTION') as string,
      perform: async () => {
        await this.api.deleteFolder(folder.id, { cascade: true });
        await this.cleanupDeletedWorkflows(workflowIds);
        this.store.notify(
          this.translate.instant('DIALOGS.DELETE_FOLDER_DONE', { name: folder.name }),
        );
      },
    });
  }

  async confirmResetProject(): Promise<boolean> {
    return this.openConfirmDelete({
      title: this.translate.instant('DIALOGS.RESET_PROJECT_TITLE') as string,
      body: this.translate.instant('DIALOGS.RESET_PROJECT_BODY') as string,
      confirmLabel: this.translate.instant('DIALOGS.RESET_PROJECT_ACTION') as string,
      perform: async () => {
        const res = await this.api.resetProject();
        await this.cleanupDeletedWorkflows('all');
        this.store.notify(
          this.translate.instant('DIALOGS.RESET_PROJECT_DONE', {
            folders: res.deletedFolders,
            workflows: res.deletedWorkflows,
            runs: res.deletedRuns,
          }),
        );
      },
    });
  }

  private async openConfirmDelete(data: ConfirmDeleteDialogData): Promise<boolean> {
    const [dialog, { ConfirmDeleteDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./confirm-delete-dialog.component'),
    ]);
    const ref = dialog.open(ConfirmDeleteDialogComponent, {
      width: '440px',
      role: 'alertdialog',
      data,
    });
    return Boolean(await firstValueFrom(ref.afterClosed()));
  }

  private async cleanupDeletedWorkflows(deleted: ReadonlySet<string> | 'all'): Promise<void> {
    const activeId = this.store.activeWorkflowId();
    const activeRemoved = activeId !== null && (deleted === 'all' || deleted.has(activeId));
    if (activeRemoved) {
      await this.store.loadWorkflow(null);
    }
    await Promise.all([this.store.refreshTree(), this.store.refreshOpenAlerts()]);
    if (activeRemoved && /^\/(workflows|routines)\//.test(this.router.url)) {
      await this.router.navigate(['/workflows']);
    }
  }

  async openImportWorkflow(folderId?: string): Promise<void> {
    const [dialog, { ImportWorkflowDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./import-workflow-dialog.component'),
    ]);
    dialog.open(ImportWorkflowDialogComponent, {
      width: '440px',
      data: folderId,
    });
  }

  async openAddNode(data?: AddNodeDialogData): Promise<void> {
    const [dialog, { AddNodeDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./add-node-dialog.component'),
    ]);
    dialog.open(AddNodeDialogComponent, {
      width: '480px',
      data: data ?? null,
    });
  }

  async openCatalog(): Promise<void> {
    const [dialog, { CatalogDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./catalog-dialog.component'),
    ]);
    const ref = dialog.open(CatalogDialogComponent, { width: '640px' });
    const selected = (await firstValueFrom(ref.afterClosed())) as NodeCatalogItem | undefined;
    if (selected) {
      await this.addNodeToDraftOrInspect(selected);
    }
  }

  async openNodeDetail(item: NodeCatalogItem): Promise<void> {
    const [dialog, { NodeDetailDialogComponent }] = await Promise.all([
      this.getDialog(),
      import('./catalog-dialog.component'),
    ]);
    const ref = dialog.open(NodeDetailDialogComponent, {
      width: '460px',
      data: item,
    });
    const shouldAdd = (await firstValueFrom(ref.afterClosed())) as boolean | undefined;
    if (shouldAdd) {
      await this.addNodeToDraftOrInspect(item);
    }
  }

  async addNodeToDraftOrInspect(item: NodeCatalogItem): Promise<void> {
    const detail = this.store.activeWorkflowDetail();
    if (
      !detail ||
      detail.workflow.status === 'PUBLISHED' ||
      detail.workflow.status === 'ARCHIVED'
    ) {
      await this.openNodeDetail(item);
      return;
    }

    const baseGraph = detail.draftVersion?.graph ??
      detail.publishedVersion?.graph ?? {
        schemaVersion: 2 as const,
        nodes: [],
        edges: [],
      };
    const nextX = 80 + baseGraph.nodes.length * 260;
    const nextNode: GraphNodeV3 = {
      id: crypto.randomUUID(),
      nodeType: item.manifest.key,
      nodeVersion: item.manifest.version,
      label: this.i18n.localizedText(item.manifest.name, item.manifest.key),
      config: {},
      contextMode: 'result_only',
      ...(item.manifest.kind === 'TRIGGER' ? { activation: { mode: 'manual' as const } } : {}),
      ...(item.manifest.kind === 'DESTINATION' ? { preserveIncomingKind: true } : {}),
      status: 'DRAFT',
      approved: false,
      position: { x: nextX, y: 120 },
    };

    try {
      await this.api.saveDraftGraph(detail.workflow.id, {
        ...baseGraph,
        schemaVersion: 2,
        nodes: [...baseGraph.nodes, nextNode],
      });
      await this.store.loadWorkflow(detail.workflow.id);
      this.store.notify(this.translate.instant('COMMON.NODE_ADDED'));
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }
}
