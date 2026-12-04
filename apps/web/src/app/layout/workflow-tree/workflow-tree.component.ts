import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import type { FolderTreeNode, LifecycleStatus } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';

/** Левая панель: дерево папок и сценариев со статусами и контекстным меню (§14.2). */
@Component({
  selector: 'els-workflow-tree',
  imports: [NgTemplateOutlet, MatMenuModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex h-full flex-col bg-[var(--el-bg-surface)] text-[var(--el-text)]">
      <div class="flex-1 overflow-y-auto px-2 py-2">
        @if (folders().length === 0) {
          <p class="px-2 py-4 text-xs text-[var(--el-text-muted)]">
            {{ 'TREE.EMPTY' | translate }}
          </p>
        } @else {
          <ul class="flex flex-col gap-0.5" role="list">
            @for (folder of folders(); track folder.id) {
              <ng-container
                [ngTemplateOutlet]="folderTpl"
                [ngTemplateOutletContext]="{ $implicit: folder, depth: 0 }"
              />
            }
          </ul>
        }
      </div>

      <!-- V3-11b: создание и импорт — в разделе сценариев (раньше «Импорт» был в шапке). -->
      <div class="flex items-center gap-1.5 border-t border-[var(--el-border)] p-2">
        <button
          type="button"
          class="flex-1 rounded-[var(--el-radius)] bg-[var(--el-accent)] px-3 py-2 text-xs font-semibold text-white hover:brightness-110"
          data-testid="create-workflow-btn"
          (click)="createWorkflow.emit()"
        >
          {{ 'TREE.CREATE_WORKFLOW' | translate }}
        </button>
        <button
          type="button"
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-2 text-xs hover:border-[var(--el-accent)]"
          [matMenuTriggerFor]="treeMenu"
          [attr.aria-label]="'TREE.MORE_ACTIONS' | translate"
          data-testid="tree-more"
        >
          ⋯
        </button>
        <mat-menu #treeMenu="matMenu" yPosition="above">
          <button mat-menu-item type="button" (click)="createFolder.emit()">
            {{ 'TREE.ADD_FOLDER' | translate }}
          </button>
          <button
            mat-menu-item
            type="button"
            data-testid="tree-import"
            (click)="importWorkflow.emit()"
          >
            {{ 'TREE.IMPORT' | translate }}
          </button>
          <button mat-menu-item type="button" (click)="openCatalog.emit()">
            {{ 'TREE.CATALOG' | translate }}
          </button>
          <button
            mat-menu-item
            type="button"
            class="!text-[var(--el-danger)]"
            data-testid="tree-reset-project"
            (click)="resetProject.emit()"
          >
            {{ 'TREE.RESET_PROJECT' | translate }}
          </button>
        </mat-menu>
      </div>
    </div>

    <ng-template #folderTpl let-folder let-depth="depth">
      <li [attr.data-folder-id]="folder.id">
        <div
          class="group flex items-center gap-1 rounded-[var(--el-radius)] pr-1 hover:bg-[var(--el-bg-overlay)]"
          [style.padding-inline-start.px]="8 + depth * 12"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs font-medium text-[var(--el-text)]"
            [attr.aria-expanded]="!isCollapsed(folder.id)"
            [attr.aria-label]="'TREE.TOGGLE_FOLDER' | translate: { name: folder.name }"
            (click)="toggleFolder(folder.id)"
            (contextmenu)="onContextMenu($event, folderMenuTrigger)"
          >
            <span aria-hidden="true" class="w-3 text-[var(--el-text-muted)]">
              {{ isCollapsed(folder.id) ? '▸' : '▾' }}
            </span>
            <span class="truncate">{{ folder.name }}</span>
          </button>

          <button
            #folderMenuTrigger="matMenuTrigger"
            type="button"
            [matMenuTriggerFor]="folderMenu"
            [attr.aria-label]="'TREE.FOLDER_ACTIONS' | translate: { name: folder.name }"
            data-testid="tree-folder-actions"
            class="rounded px-1 py-0.5 text-xs text-[var(--el-text-muted)] opacity-75 hover:bg-[var(--el-bg-canvas)] hover:text-[var(--el-text)] hover:opacity-100"
          >
            ⋮
          </button>
          <mat-menu #folderMenu="matMenu">
            <button mat-menu-item type="button" (click)="createWorkflowIn.emit(folder.id)">
              {{ 'TREE.CREATE_WORKFLOW_HERE' | translate }}
            </button>
            <button
              mat-menu-item
              type="button"
              class="!text-[var(--el-danger)]"
              data-testid="tree-delete-folder"
              (click)="deleteFolder.emit(folder)"
            >
              {{ 'TREE.DELETE_FOLDER' | translate }}
            </button>
          </mat-menu>
        </div>

        @if (!isCollapsed(folder.id)) {
          <ul class="flex flex-col gap-0.5" role="list">
            @for (workflow of folder.workflows ?? folder.routines; track workflow.id) {
              <li
                class="group flex items-center gap-1 rounded-[var(--el-radius)] pr-1"
                [class.bg-[rgba(47,129,247,0.16)]]="selectedWorkflowId() === workflow.id"
                [style.padding-inline-start.px]="20 + depth * 12"
                [attr.data-workflow-id]="workflow.id"
                [attr.data-workflow-status]="workflow.status"
              >
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs"
                  [attr.aria-current]="selectedWorkflowId() === workflow.id ? 'page' : null"
                  (click)="selectWorkflow.emit(workflow.id)"
                  (contextmenu)="onContextMenu($event, workflowMenuTrigger)"
                >
                  <span aria-hidden="true" [class]="statusIconClass(workflow.status)">
                    {{ statusGlyph(workflow.status) }}
                  </span>
                  <span class="min-w-0 flex-1 truncate">{{ workflow.name }}</span>
                  <span
                    class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                    [class]="statusBadgeClass(workflow.status)"
                  >
                    {{ 'STATUS.' + workflow.status | translate }}
                  </span>
                </button>

                <button
                  #workflowMenuTrigger="matMenuTrigger"
                  type="button"
                  [matMenuTriggerFor]="workflowMenu"
                  [attr.aria-label]="'TREE.WORKFLOW_ACTIONS' | translate: { name: workflow.name }"
                  class="rounded px-1 py-0.5 text-xs text-[var(--el-text-muted)] opacity-75 hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)] hover:opacity-100"
                >
                  ⋮
                </button>
                <mat-menu #workflowMenu="matMenu">
                  <button
                    mat-menu-item
                    type="button"
                    (click)="renameWorkflow.emit({ id: workflow.id, name: workflow.name })"
                  >
                    {{ 'TREE.RENAME' | translate }}
                  </button>
                  <button mat-menu-item type="button" (click)="exportWorkflow.emit(workflow.id)">
                    {{ 'TREE.EXPORT_JSON' | translate }}
                  </button>
                  <button
                    mat-menu-item
                    type="button"
                    class="!text-[var(--el-danger)]"
                    data-testid="tree-delete-workflow"
                    (click)="deleteWorkflow.emit({ id: workflow.id, name: workflow.name })"
                  >
                    {{ 'TREE.DELETE' | translate }}
                  </button>
                </mat-menu>
              </li>
            }

            @if ((folder.workflows ?? folder.routines).length === 0) {
              <li
                class="flex flex-col items-start gap-1 py-1"
                [style.padding-inline-start.px]="20 + depth * 12"
                data-testid="tree-folder-empty"
              >
                <span class="text-[11px] text-[var(--el-text-muted)]">
                  {{ 'TREE.FOLDER_EMPTY' | translate }}
                </span>
                <button
                  type="button"
                  class="rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--el-accent)] hover:bg-[var(--el-bg-overlay)]"
                  data-testid="tree-create-workflow-here"
                  (click)="createWorkflowIn.emit(folder.id)"
                >
                  {{ 'TREE.CREATE_WORKFLOW_HERE' | translate }}
                </button>
              </li>
            }

            @for (child of folder.children; track child.id) {
              <ng-container
                [ngTemplateOutlet]="folderTpl"
                [ngTemplateOutletContext]="{ $implicit: child, depth: depth + 1 }"
              />
            }
          </ul>
        }
      </li>
    </ng-template>
  `,
})
export class WorkflowTreeComponent {
  readonly folders = input.required<FolderTreeNode[]>();
  readonly selectedWorkflowId = input<string | null>(null);

  readonly selectWorkflow = output<string>();
  readonly createFolder = output();
  readonly openCatalog = output();
  readonly createWorkflow = output();
  /** Создать сценарий сразу в выбранной (обычно пустой) папке. */
  readonly createWorkflowIn = output<string>();
  readonly renameWorkflow = output<{ id: string; name: string }>();
  readonly deleteWorkflow = output<{ id: string; name: string }>();
  readonly deleteFolder = output<FolderTreeNode>();
  readonly resetProject = output();
  readonly exportWorkflow = output<string>();
  readonly importWorkflow = output();

  private readonly collapsedIds = signal<Set<string>>(new Set());

  isCollapsed(folderId: string): boolean {
    return this.collapsedIds().has(folderId);
  }

  toggleFolder(folderId: string): void {
    this.collapsedIds.update((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  }

  onContextMenu(event: MouseEvent, trigger: { openMenu(): void }): void {
    event.preventDefault();
    trigger.openMenu();
  }

  statusGlyph(status: LifecycleStatus): string {
    switch (status) {
      case 'DEMO':
        return '◆';
      case 'PUBLISHED':
        return '●';
      case 'DRAFT':
        return '○';
      case 'ARCHIVED':
        return '□';
    }
  }

  statusIconClass(status: LifecycleStatus): string {
    switch (status) {
      case 'DEMO':
        return 'text-[var(--el-demo)]';
      case 'PUBLISHED':
        return 'text-[var(--el-success)]';
      case 'DRAFT':
      case 'ARCHIVED':
        return 'text-[var(--el-text-muted)]';
    }
  }

  statusBadgeClass(status: LifecycleStatus): string {
    switch (status) {
      case 'DEMO':
        return 'border border-dashed border-[var(--el-demo)] bg-[rgba(210,153,34,0.14)] text-[var(--el-demo)]';
      case 'PUBLISHED':
        return 'border border-[var(--el-success)] bg-[rgba(46,160,67,0.14)] text-[var(--el-success)]';
      case 'DRAFT':
      case 'ARCHIVED':
        return 'border border-[var(--el-border)] bg-[var(--el-bg-canvas)] text-[var(--el-text-muted)]';
    }
  }
}
