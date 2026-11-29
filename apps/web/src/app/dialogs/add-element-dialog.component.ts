import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { ElementKind } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { VoiceButtonComponent } from '../shared/voice-button/voice-button.component';

export interface AddElementDialogData {
  kind?: ElementKind;
  promptText?: string;
}

@Component({
  selector: 'els-add-element-dialog',
  imports: [FormsModule, MatButtonModule, MatDialogModule, TranslatePipe, VoiceButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'DIALOGS.ADD_ELEMENT_TITLE' | translate }}
    </h1>
    <mat-dialog-content class="flex flex-col gap-3 !pt-1 min-w-80">
      <p
        class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-xs text-[var(--el-text-muted)]"
      >
        {{ 'DIALOGS.ADD_ELEMENT_STUB' | translate }}
      </p>

      <div class="flex flex-col gap-1">
        <label for="element-kind" class="text-xs font-medium text-[var(--el-text-muted)]">
          {{ 'DIALOGS.ADD_ELEMENT_KIND' | translate }}
        </label>
        <select
          id="element-kind"
          name="kind"
          [(ngModel)]="kind"
          class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
        >
          <option value="SOURCE">{{ 'ELEMENT_KIND.SOURCE' | translate }}</option>
          <option value="MANIPULATOR">{{ 'ELEMENT_KIND.MANIPULATOR' | translate }}</option>
          <option value="RECEIVER">{{ 'ELEMENT_KIND.RECEIVER' | translate }}</option>
        </select>
      </div>

      <div class="flex flex-col gap-1">
        <label for="element-prompt" class="text-xs font-medium text-[var(--el-text-muted)]">
          {{ 'DIALOGS.ADD_ELEMENT_PROMPT' | translate }}
        </label>
        <div class="flex items-start gap-2">
          <textarea
            #promptArea
            id="element-prompt"
            name="prompt"
            rows="4"
            [(ngModel)]="promptText"
            class="flex-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          ></textarea>
          <els-voice-button
            [targetInput]="promptArea"
            (transcribed)="promptText = promptArea.value"
          />
        </div>
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="dialogRef.close()">
        {{ 'DIALOGS.CLOSE' | translate }}
      </button>
    </mat-dialog-actions>
  `,
})
export class AddElementDialogComponent {
  readonly dialogRef = inject(MatDialogRef<AddElementDialogComponent>);
  readonly data = inject<AddElementDialogData | null>(MAT_DIALOG_DATA, { optional: true });

  kind: ElementKind = this.data?.kind ?? 'MANIPULATOR';
  promptText = this.data?.promptText ?? '';
}
