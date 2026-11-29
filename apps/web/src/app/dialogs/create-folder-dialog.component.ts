import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { FolderTreeNode } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../core/api.service';
import { ShellStoreService } from '../core/shell-store.service';
import { apiErrorMessage } from '../core/api-error';

@Component({
  selector: 'els-create-folder-dialog',
  imports: [FormsModule, MatButtonModule, MatDialogModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'DIALOGS.CREATE_FOLDER_TITLE' | translate }}
    </h1>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="flex flex-col gap-3 !pt-1">
        <div class="flex flex-col gap-1">
          <label for="folder-name" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.FOLDER_NAME_LABEL' | translate }}
          </label>
          <input
            id="folder-name"
            name="name"
            type="text"
            required
            maxlength="120"
            [(ngModel)]="name"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          />
        </div>

        <div class="flex flex-col gap-1">
          <label for="folder-parent" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.FOLDER_PARENT_LABEL' | translate }}
          </label>
          <select
            id="folder-parent"
            name="parentId"
            [(ngModel)]="parentId"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          >
            <option value="">{{ 'DIALOGS.FOLDER_ROOT' | translate }}</option>
            @for (folder of flatFolders(); track folder.id) {
              <option [value]="folder.id">{{ folder.name }}</option>
            }
          </select>
        </div>

        @if (errorText()) {
          <p role="alert" class="text-xs text-[var(--el-danger)]">{{ errorText() }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end" class="gap-2">
        <button mat-button type="button" (click)="dialogRef.close(false)">
          {{ 'DIALOGS.CANCEL' | translate }}
        </button>
        <button
          mat-flat-button
          type="submit"
          [disabled]="submitting() || !name.trim()"
          class="!bg-[var(--el-accent)] !text-white"
        >
          {{ 'DIALOGS.CREATE' | translate }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class CreateFolderDialogComponent {
  readonly dialogRef = inject(MatDialogRef<CreateFolderDialogComponent>);
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);

  name = '';
  parentId = '';
  readonly submitting = signal(false);
  readonly errorText = signal('');

  flatFolders(): FolderTreeNode[] {
    const out: FolderTreeNode[] = [];
    const walk = (nodes: FolderTreeNode[]): void => {
      for (const n of nodes) {
        out.push(n);
        walk(n.children);
      }
    };
    walk(this.store.folders());
    return out;
  }

  async submit(): Promise<void> {
    const trimmed = this.name.trim();
    if (!trimmed || this.submitting()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      await this.api.createFolder({
        name: trimmed,
        ...(this.parentId ? { parentId: this.parentId } : {}),
      });
      await this.store.refreshTree();
      this.dialogRef.close(true);
    } catch (error) {
      this.errorText.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.submitting.set(false);
    }
  }
}
