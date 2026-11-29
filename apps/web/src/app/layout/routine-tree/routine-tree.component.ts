import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { MatMenuModule } from '@angular/material/menu';
import type { FolderTreeNode, LifecycleStatus } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';

/** Левая панель: дерево папок и рутин со статусами и контекстным меню (§14.2). */
@Component({
  selector: 'els-routine-tree',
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

      <div class="border-t border-[var(--el-border)] p-2 flex flex-col gap-2">
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="flex-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--el-accent)]"
            (click)="createFolder.emit()"
          >
            {{ 'TREE.ADD_FOLDER' | translate }}
          </button>
          <button
            type="button"
            class="flex-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--el-accent)]"
            (click)="openCatalog.emit()"
          >
            {{ 'TREE.CATALOG' | translate }}
          </button>
        </div>
        <button
          type="button"
          class="w-full rounded-[var(--el-radius)] bg-[var(--el-accent)] px-3 py-2 text-xs font-semibold text-white hover:brightness-110"
          data-testid="create-routine-btn"
          (click)="createRoutine.emit()"
        >
          {{ 'TREE.CREATE_ROUTINE' | translate }}
        </button>
      </div>
    </div>

    <ng-template #folderTpl let-folder let-depth="depth">
      <li>
        <button
          type="button"
          class="flex w-full items-center gap-1.5 rounded-[var(--el-radius)] px-2 py-1.5 text-left text-xs font-medium text-[var(--el-text)] hover:bg-[var(--el-bg-overlay)]"
          [style.padding-inline-start.px]="8 + depth * 12"
          [attr.aria-expanded]="!isCollapsed(folder.id)"
          [attr.aria-label]="'TREE.TOGGLE_FOLDER' | translate: { name: folder.name }"
          (click)="toggleFolder(folder.id)"
        >
          <span aria-hidden="true" class="w-3 text-[var(--el-text-muted)]">
            {{ isCollapsed(folder.id) ? '▸' : '▾' }}
          </span>
          <span class="truncate">{{ folder.name }}</span>
        </button>

        @if (!isCollapsed(folder.id)) {
          <ul class="flex flex-col gap-0.5" role="list">
            @for (routine of folder.routines; track routine.id) {
              <li
                class="group flex items-center gap-1 rounded-[var(--el-radius)] pr-1"
                [class.bg-[rgba(47,129,247,0.16)]]="selectedRoutineId() === routine.id"
                [style.padding-inline-start.px]="20 + depth * 12"
                [attr.data-routine-id]="routine.id"
                [attr.data-routine-status]="routine.status"
              >
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs"
                  [attr.aria-current]="selectedRoutineId() === routine.id ? 'page' : null"
                  (click)="selectRoutine.emit(routine.id)"
                  (contextmenu)="onRoutineContextMenu($event, routineMenuTrigger)"
                >
                  <span aria-hidden="true" [class]="statusIconClass(routine.status)">
                    {{ statusGlyph(routine.status) }}
                  </span>
                  <span class="min-w-0 flex-1 truncate">{{ routine.name }}</span>
                  <span
                    class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                    [class]="statusBadgeClass(routine.status)"
                  >
                    {{ 'STATUS.' + routine.status | translate }}
                  </span>
                </button>

                <button
                  #routineMenuTrigger="matMenuTrigger"
                  type="button"
                  [matMenuTriggerFor]="routineMenu"
                  [attr.aria-label]="'TREE.ROUTINE_ACTIONS' | translate: { name: routine.name }"
                  class="rounded px-1 py-0.5 text-xs text-[var(--el-text-muted)] opacity-75 hover:bg-[var(--el-bg-overlay)] hover:text-[var(--el-text)] hover:opacity-100"
                >
                  ⋮
                </button>
                <mat-menu #routineMenu="matMenu">
                  <button
                    mat-menu-item
                    type="button"
                    (click)="renameRoutine.emit({ id: routine.id, name: routine.name })"
                  >
                    {{ 'TREE.RENAME' | translate }}
                  </button>
                  <button mat-menu-item type="button" (click)="exportRoutine.emit(routine.id)">
                    {{ 'TREE.EXPORT_JSON' | translate }}
                  </button>
                  <button mat-menu-item type="button" (click)="archiveRoutine.emit(routine.id)">
                    {{ 'TREE.ARCHIVE' | translate }}
                  </button>
                </mat-menu>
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
export class RoutineTreeComponent {
  readonly folders = input.required<FolderTreeNode[]>();
  readonly selectedRoutineId = input<string | null>(null);

  readonly selectRoutine = output<string>();
  readonly createFolder = output();
  readonly openCatalog = output();
  readonly createRoutine = output();
  readonly renameRoutine = output<{ id: string; name: string }>();
  readonly archiveRoutine = output<string>();
  readonly exportRoutine = output<string>();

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

  onRoutineContextMenu(event: MouseEvent, trigger: { openMenu(): void }): void {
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
