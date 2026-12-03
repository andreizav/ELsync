import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../core/api.service';
import { ShellStoreService } from '../core/shell-store.service';
import { apiErrorMessage } from '../core/api-error';

export interface RenameWorkflowDialogData {
  id: string;
  name: string;
}

@Component({
  selector: 'els-rename-workflow-dialog',
  imports: [FormsModule, MatButtonModule, MatDialogModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'DIALOGS.RENAME_WORKFLOW_TITLE' | translate }}
    </h1>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="flex flex-col gap-3 !pt-1 min-w-80">
        <div class="flex flex-col gap-1">
          <label for="rename-workflow" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.WORKFLOW_NAME_LABEL' | translate }}
          </label>
          <input
            id="rename-workflow"
            name="name"
            type="text"
            required
            maxlength="200"
            [(ngModel)]="name"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          />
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
          {{ 'DIALOGS.SAVE' | translate }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class RenameWorkflowDialogComponent {
  readonly dialogRef = inject(MatDialogRef<RenameWorkflowDialogComponent>);
  readonly data = inject<RenameWorkflowDialogData>(MAT_DIALOG_DATA);
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly translate = inject(TranslateService);

  name = this.data.name;
  readonly submitting = signal(false);
  readonly errorText = signal('');

  async submit(): Promise<void> {
    const trimmed = this.name.trim();
    if (!trimmed || this.submitting()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      await this.api.updateWorkflow(this.data.id, { name: trimmed });
      await this.store.refreshTree();
      if (this.store.activeWorkflowId() === this.data.id) {
        await this.store.loadWorkflow(this.data.id);
      }
      this.dialogRef.close(true);
    } catch (error) {
      this.errorText.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.submitting.set(false);
    }
  }
}
