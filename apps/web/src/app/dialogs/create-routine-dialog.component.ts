import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import type { ExecutionMode, FolderTreeNode } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../core/api.service';
import { ShellStoreService } from '../core/shell-store.service';

export interface CreateRoutineDialogData {
  folderId?: string;
  promptText?: string;
  title?: string;
  executionMode?: ExecutionMode;
}

@Component({
  selector: 'els-create-routine-dialog',
  imports: [FormsModule, MatButtonModule, MatDialogModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'DIALOGS.CREATE_ROUTINE_TITLE' | translate }}
    </h1>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="flex flex-col gap-3 !pt-1 min-w-80">
        <p
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-xs text-[var(--el-text-muted)]"
        >
          {{ 'DIALOGS.ROUTINE_WIZARD_STUB_HINT' | translate }}
        </p>

        @if (data?.promptText) {
          <div class="flex flex-col gap-1">
            <span class="text-xs font-medium text-[var(--el-text-muted)]">
              {{ 'DIALOGS.INITIAL_PROMPT_PREVIEW' | translate }}
            </span>
            <p
              class="max-h-28 overflow-y-auto rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-xs text-[var(--el-text)] whitespace-pre-wrap"
            >
              {{ data?.promptText }}
            </p>
          </div>
        }

        <div class="flex flex-col gap-1">
          <label for="routine-name" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.ROUTINE_NAME_LABEL' | translate }}
          </label>
          <input
            id="routine-name"
            name="name"
            type="text"
            required
            maxlength="200"
            [(ngModel)]="name"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          />
        </div>

        <div class="flex flex-col gap-1">
          <label for="routine-folder" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.ROUTINE_FOLDER_LABEL' | translate }}
          </label>
          <select
            id="routine-folder"
            name="folderId"
            required
            [(ngModel)]="folderId"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          >
            @for (folder of flatFolders(); track folder.id) {
              <option [value]="folder.id">{{ folder.name }}</option>
            }
          </select>
        </div>

        <div class="flex flex-col gap-1">
          <label for="routine-mode" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.ROUTINE_MODE_LABEL' | translate }}
          </label>
          <select
            id="routine-mode"
            name="executionMode"
            [(ngModel)]="executionMode"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          >
            <option value="auto">{{ 'DIALOGS.ROUTINE_MODE_AUTO' | translate }}</option>
            <option value="step_confirm">
              {{ 'DIALOGS.ROUTINE_MODE_STEP_CONFIRM' | translate }}
            </option>
          </select>
        </div>

        @if (errorText()) {
          <p role="alert" class="text-xs text-[var(--el-danger)]">{{ errorText() }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end" class="gap-2">
        <button mat-button type="button" (click)="dialogRef.close()">
          {{ 'DIALOGS.CANCEL' | translate }}
        </button>
        <button
          mat-flat-button
          type="submit"
          [disabled]="submitting() || !name.trim() || !folderId"
          class="!bg-[var(--el-accent)] !text-white"
        >
          {{ 'DIALOGS.CREATE' | translate }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class CreateRoutineDialogComponent {
  readonly dialogRef = inject(MatDialogRef<CreateRoutineDialogComponent>);
  readonly data = inject<CreateRoutineDialogData | null>(MAT_DIALOG_DATA, { optional: true });
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly router = inject(Router);

  name = this.data?.title ?? '';
  folderId = this.data?.folderId ?? this.firstFolderId();
  executionMode: ExecutionMode = this.data?.executionMode ?? 'auto';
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
    if (!trimmed || !this.folderId || this.submitting()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      const detail = await this.api.createRoutine({
        folderId: this.folderId,
        name: trimmed,
        executionMode: this.executionMode,
        concurrency: 1,
        priority: 0,
        ...(this.data?.promptText ? { description: this.data.promptText } : {}),
      });
      await this.store.refreshTree();
      this.dialogRef.close(detail.routine.id);
      await this.router.navigate(['/routines', detail.routine.id]);
    } catch (error) {
      this.errorText.set(error instanceof Error ? error.message : 'Error');
    } finally {
      this.submitting.set(false);
    }
  }

  private firstFolderId(): string {
    return this.store.folders()[0]?.id ?? '';
  }
}
