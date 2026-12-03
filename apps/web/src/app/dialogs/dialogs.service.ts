import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import type { GraphNodeV3, NodeCatalogItem } from '@elsync/shared';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../core/api.service';
import { apiErrorMessage } from '../core/api-error';
import { I18nService } from '../core/i18n.service';
import { ShellStoreService } from '../core/shell-store.service';
import type { AddNodeDialogData } from './add-node-dialog.component';
import type { CreateWorkflowDialogData } from './create-workflow-dialog.component';

/** Координация диалогов оболочки на базе Material MDC с ленивой загрузкой компонентов. */
@Injectable({ providedIn: 'root' })
export class DialogsService {
  private readonly dialog = inject(MatDialog);
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly i18n = inject(I18nService);
  private readonly translate = inject(TranslateService);

  async openCreateFolder(): Promise<void> {
    const { CreateFolderDialogComponent } = await import('./create-folder-dialog.component');
    this.dialog.open(CreateFolderDialogComponent, { width: '400px' });
  }

  async openCreateWorkflow(data?: CreateWorkflowDialogData): Promise<void> {
    const { CreateWorkflowDialogComponent } = await import('./create-workflow-dialog.component');
    this.dialog.open(CreateWorkflowDialogComponent, {
      width: '460px',
      data: data ?? null,
    });
  }

  async openRenameWorkflow(id: string, name: string): Promise<void> {
    const { RenameWorkflowDialogComponent } = await import('./rename-workflow-dialog.component');
    this.dialog.open(RenameWorkflowDialogComponent, {
      width: '400px',
      data: { id, name },
    });
  }

  async openImportWorkflow(folderId?: string): Promise<void> {
    const { ImportWorkflowDialogComponent } = await import('./import-workflow-dialog.component');
    this.dialog.open(ImportWorkflowDialogComponent, {
      width: '440px',
      data: folderId,
    });
  }

  async openAddNode(data?: AddNodeDialogData): Promise<void> {
    const { AddNodeDialogComponent } = await import('./add-node-dialog.component');
    this.dialog.open(AddNodeDialogComponent, {
      width: '480px',
      data: data ?? null,
    });
  }

  async openCatalog(): Promise<void> {
    const { CatalogDialogComponent } = await import('./catalog-dialog.component');
    const ref = this.dialog.open(CatalogDialogComponent, { width: '640px' });
    const selected = (await firstValueFrom(ref.afterClosed())) as NodeCatalogItem | undefined;
    if (selected) {
      await this.addNodeToDraftOrInspect(selected);
    }
  }

  async openNodeDetail(item: NodeCatalogItem): Promise<void> {
    const { NodeDetailDialogComponent } = await import('./catalog-dialog.component');
    const ref = this.dialog.open(NodeDetailDialogComponent, {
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
