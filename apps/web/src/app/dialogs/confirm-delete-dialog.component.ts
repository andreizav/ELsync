import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { apiErrorMessage } from '../core/api-error';

export interface ConfirmDeleteDialogData {
  title: string;
  body: string;
  confirmLabel: string;
  perform: () => Promise<void>;
}

/** Универсальный диалог подтверждения необратимого удаления (сценарий, папка, очистка проекта). */
@Component({
  selector: 'els-confirm-delete-dialog',
  imports: [MatButtonModule, MatDialogModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div data-testid="confirm-delete-dialog">
      <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
        {{ data.title }}
      </h1>
      <mat-dialog-content class="flex flex-col gap-3 !pt-1 min-w-80">
        <p class="text-xs leading-relaxed text-[var(--el-text)]">
          {{ data.body }}
        </p>
        @if (errorText()) {
          <p
            role="alert"
            class="text-xs text-[var(--el-danger)]"
            data-testid="confirm-delete-error"
          >
            {{ errorText() }}
          </p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end" class="gap-2">
        <button
          mat-button
          type="button"
          data-testid="confirm-delete-cancel"
          [disabled]="submitting()"
          (click)="dialogRef.close(false)"
        >
          {{ 'DIALOGS.CANCEL' | translate }}
        </button>
        <button
          mat-flat-button
          type="button"
          data-testid="confirm-delete-submit"
          [disabled]="submitting()"
          class="!bg-[var(--el-danger)] !text-white"
          (click)="confirm()"
        >
          {{ data.confirmLabel }}
        </button>
      </mat-dialog-actions>
    </div>
  `,
})
export class ConfirmDeleteDialogComponent {
  readonly dialogRef = inject(MatDialogRef<ConfirmDeleteDialogComponent, boolean>);
  readonly data = inject<ConfirmDeleteDialogData>(MAT_DIALOG_DATA);
  private readonly translate = inject(TranslateService);

  readonly submitting = signal(false);
  readonly errorText = signal('');

  async confirm(): Promise<void> {
    if (this.submitting()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      await this.data.perform();
      this.dialogRef.close(true);
    } catch (error) {
      this.errorText.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.submitting.set(false);
    }
  }
}
