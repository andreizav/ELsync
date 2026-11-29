import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import type { ElementCatalogItem, GraphNode } from '@elsync/shared';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../core/api.service';
import { apiErrorMessage } from '../core/api-error';
import { I18nService } from '../core/i18n.service';
import { ShellStoreService } from '../core/shell-store.service';
import type { AddElementDialogData } from './add-element-dialog.component';
import type { CreateRoutineDialogData } from './create-routine-dialog.component';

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

  async openCreateRoutine(data?: CreateRoutineDialogData): Promise<void> {
    const { CreateRoutineDialogComponent } = await import('./create-routine-dialog.component');
    this.dialog.open(CreateRoutineDialogComponent, {
      width: '460px',
      data: data ?? null,
    });
  }

  async openRenameRoutine(id: string, name: string): Promise<void> {
    const { RenameRoutineDialogComponent } = await import('./rename-routine-dialog.component');
    this.dialog.open(RenameRoutineDialogComponent, {
      width: '400px',
      data: { id, name },
    });
  }

  async openImportRoutine(folderId?: string): Promise<void> {
    const { ImportRoutineDialogComponent } = await import('./import-routine-dialog.component');
    this.dialog.open(ImportRoutineDialogComponent, {
      width: '440px',
      data: folderId,
    });
  }

  async openAddElement(data?: AddElementDialogData): Promise<void> {
    const { AddElementDialogComponent } = await import('./add-element-dialog.component');
    this.dialog.open(AddElementDialogComponent, {
      width: '480px',
      data: data ?? null,
    });
  }

  async openCatalog(): Promise<void> {
    const { CatalogDialogComponent } = await import('./catalog-dialog.component');
    const ref = this.dialog.open(CatalogDialogComponent, { width: '640px' });
    const selected = (await firstValueFrom(ref.afterClosed())) as ElementCatalogItem | undefined;
    if (selected) {
      await this.addElementToDraftOrInspect(selected);
    }
  }

  async openElementDetail(item: ElementCatalogItem): Promise<void> {
    const { ElementDetailDialogComponent } = await import('./catalog-dialog.component');
    const ref = this.dialog.open(ElementDetailDialogComponent, {
      width: '460px',
      data: item,
    });
    const shouldAdd = (await firstValueFrom(ref.afterClosed())) as boolean | undefined;
    if (shouldAdd) {
      await this.addElementToDraftOrInspect(item);
    }
  }

  async addElementToDraftOrInspect(item: ElementCatalogItem): Promise<void> {
    const detail = this.store.activeRoutineDetail();
    if (!detail || detail.routine.status === 'PUBLISHED' || detail.routine.status === 'ARCHIVED') {
      await this.openElementDetail(item);
      return;
    }

    const baseGraph = detail.draftVersion?.graph ??
      detail.publishedVersion?.graph ?? {
        schemaVersion: 1 as const,
        nodes: [],
        edges: [],
        triggers: [],
      };
    const nextX = 80 + baseGraph.nodes.length * 260;
    const nextNode: GraphNode = {
      id: crypto.randomUUID(),
      elementKey: item.manifest.key,
      elementVersion: item.manifest.version,
      label: this.i18n.localizedText(item.manifest.name, item.manifest.key),
      config: {},
      contextMode: 'result_only',
      ...(item.manifest.kind === 'RECEIVER' ? { preserveIncomingKind: true } : {}),
      status: 'DRAFT',
      approved: false,
      position: { x: nextX, y: 120 },
    };

    try {
      await this.api.saveDraftGraph(detail.routine.id, {
        ...baseGraph,
        nodes: [...baseGraph.nodes, nextNode],
      });
      await this.store.loadRoutine(detail.routine.id);
      this.store.notify(this.translate.instant('COMMON.NODE_ADDED'));
    } catch (error) {
      this.store.notify(
        apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')),
        'error',
      );
    }
  }
}
