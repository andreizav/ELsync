import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { type FolderTreeNode, type RoutineExport, RoutineExportSchema } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ShellStoreService } from '../core/shell-store.service';
import { apiErrorMessage } from '../core/api-error';

@Component({
  selector: 'els-import-routine-dialog',
  imports: [FormsModule, MatButtonModule, MatDialogModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'DIALOGS.IMPORT_TITLE' | translate }}
    </h1>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="flex flex-col gap-3 !pt-1 min-w-80">
        <div class="flex flex-col gap-1">
          <label for="import-file" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.IMPORT_FILE_LABEL' | translate }}
          </label>
          <input
            id="import-file"
            name="bundleFile"
            type="file"
            accept="application/json,.json"
            (change)="onFileSelected($event)"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-xs text-[var(--el-text)]"
          />
        </div>

        <div class="flex flex-col gap-1">
          <label for="import-folder" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.IMPORT_FOLDER_LABEL' | translate }}
          </label>
          <select
            id="import-folder"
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
          <label for="import-name" class="text-xs font-medium text-[var(--el-text-muted)]">
            {{ 'DIALOGS.IMPORT_NAME_LABEL' | translate }}
          </label>
          <input
            id="import-name"
            name="customName"
            type="text"
            maxlength="200"
            [(ngModel)]="customName"
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-3 py-2 text-sm text-[var(--el-text)]"
          />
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
          [disabled]="submitting() || !bundle() || !folderId"
          class="!bg-[var(--el-accent)] !text-white"
        >
          {{ 'DIALOGS.IMPORT_SUBMIT' | translate }}
        </button>
      </mat-dialog-actions>
    </form>
  `,
})
export class ImportRoutineDialogComponent {
  readonly dialogRef = inject(MatDialogRef<ImportRoutineDialogComponent>);
  private readonly preselectedFolderId = inject<string | undefined>(MAT_DIALOG_DATA, {
    optional: true,
  });
  private readonly store = inject(ShellStoreService);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);

  folderId = this.preselectedFolderId ?? this.store.folders()[0]?.id ?? '';
  customName = '';
  readonly bundle = signal<RoutineExport | null>(null);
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

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    this.errorText.set('');
    this.bundle.set(null);
    if (!file) return;

    try {
      const text = await file.text();
      const raw: unknown = JSON.parse(text);
      const parsed = RoutineExportSchema.safeParse(raw);
      if (!parsed.success) {
        this.errorText.set(this.translate.instant('DIALOGS.IMPORT_INVALID_JSON'));
        return;
      }
      this.bundle.set(parsed.data);
      if (!this.customName.trim()) {
        this.customName = parsed.data.routine.name;
      }
    } catch {
      this.errorText.set(this.translate.instant('DIALOGS.IMPORT_INVALID_JSON'));
    }
  }

  async submit(): Promise<void> {
    const bundle = this.bundle();
    if (!bundle || !this.folderId || this.submitting()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      const res = await this.store.importRoutineBundle({
        folderId: this.folderId,
        bundle,
        ...(this.customName.trim() ? { name: this.customName.trim() } : {}),
      });
      if (res.missingElements.length > 0) {
        const list = res.missingElements.map((e) => `${e.key}@${e.version}`).join(', ');
        this.store.notify(this.translate.instant('DIALOGS.IMPORT_MISSING_ELEMENTS', { list }));
      } else {
        this.store.notify(this.translate.instant('COMMON.IMPORT_SUCCESS'));
      }
      this.dialogRef.close(res.routine.id);
      await this.router.navigate(['/routines', res.routine.id]);
    } catch (error) {
      this.errorText.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
    } finally {
      this.submitting.set(false);
    }
  }
}
