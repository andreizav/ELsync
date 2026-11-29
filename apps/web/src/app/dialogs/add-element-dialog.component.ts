import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import type { ElementKind } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../core/api.service';
import { FolderBrowserComponent } from '../features/agent-job/folder-browser.component';
import { VoiceButtonComponent } from '../shared/voice-button/voice-button.component';
import { SimilarExperienceComponent } from '../shared/similar-experience/similar-experience.component';
import { apiErrorMessage } from '../core/api-error';

export interface AddElementDialogData {
  kind?: ElementKind;
  promptText?: string;
}

interface PickedFolder {
  provider: 'local' | 'gdrive';
  id: string;
  label: string;
  /** Ссылка проверки: папка Drive или список первых файлов сервера. */
  checkUrl: string | null;
}

/** Переключатели диалога по виду элемента (§14.4): «реактивный триггер», «сохранять тип входа». */
const TOGGLES: Record<ElementKind, readonly string[]> = {
  SOURCE: ['reactiveTrigger'],
  MANIPULATOR: [],
  RECEIVER: ['preserveIncomingKind'],
};

/**
 * «+ Добавить элемент» (§14.4): вид → переключатели → промпт с 🎙 → модель. Для Источника —
 * вкладка «Папка» (сервер через браузер ФС или Google Drive) с путём и ссылкой проверки; вкладка
 * «Агент» — свободный промпт. Дальше — задача `CREATE_ELEMENT` (worktree → карточки → публикация).
 */
@Component({
  selector: 'els-add-element-dialog',
  imports: [
    FormsModule,
    MatButtonModule,
    MatDialogModule,
    TranslatePipe,
    VoiceButtonComponent,
    FolderBrowserComponent,
    SimilarExperienceComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'DIALOGS.ADD_ELEMENT_TITLE' | translate }}
    </h1>
    <mat-dialog-content class="flex min-w-96 flex-col gap-3 !pt-1 text-xs">
      <label class="flex flex-col gap-1">
        <span class="text-[var(--el-text-muted)]">{{
          'DIALOGS.ADD_ELEMENT_KIND' | translate
        }}</span>
        <select
          name="kind"
          data-testid="element-kind"
          class="els-input"
          [ngModel]="kind()"
          (ngModelChange)="setKind($event)"
        >
          <option value="SOURCE">{{ 'ELEMENT_KIND.SOURCE' | translate }}</option>
          <option value="MANIPULATOR">{{ 'ELEMENT_KIND.MANIPULATOR' | translate }}</option>
          <option value="RECEIVER">{{ 'ELEMENT_KIND.RECEIVER' | translate }}</option>
        </select>
      </label>

      @for (toggle of toggles(); track toggle) {
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            [checked]="toggleValues()[toggle] === true"
            (change)="flip(toggle)"
          />
          {{ 'ADD_ELEMENT.TOGGLE.' + toggle | translate }}
        </label>
      }

      @if (kind() === 'SOURCE') {
        <div class="flex gap-1" role="tablist">
          @for (item of tabs; track item) {
            <button
              type="button"
              role="tab"
              class="rounded px-2 py-0.5"
              [attr.data-testid]="'element-tab-' + item"
              [class.bg-[var(--el-accent)]]="tab() === item"
              [attr.aria-selected]="tab() === item"
              (click)="tab.set(item)"
            >
              {{ 'ADD_ELEMENT.TAB_' + item.toUpperCase() | translate }}
            </button>
          }
        </div>
      }

      @if (kind() === 'SOURCE' && tab() === 'folder') {
        @if (folder(); as picked) {
          <div
            class="rounded-[var(--el-radius)] border border-[var(--el-success)] p-2"
            data-testid="picked-folder"
          >
            <div class="font-mono">{{ picked.label }}</div>
            @if (picked.checkUrl; as url) {
              <a
                class="text-[var(--el-accent)] underline"
                [href]="url"
                target="_blank"
                rel="noopener"
              >
                {{ 'ADD_ELEMENT.CHECK_LINK' | translate }}
              </a>
            }
            <button type="button" class="ml-2 underline" (click)="folder.set(null)">
              {{ 'ADD_ELEMENT.CHANGE' | translate }}
            </button>
          </div>
        } @else {
          <div class="flex gap-1">
            <button
              type="button"
              class="els-btn"
              [class.border-[var(--el-accent)]]="folderSource() === 'local'"
              (click)="folderSource.set('local')"
            >
              {{ 'INPUT_CARD.FOLDER_LOCAL' | translate }}
            </button>
            <button
              type="button"
              class="els-btn"
              [class.border-[var(--el-accent)]]="folderSource() === 'gdrive'"
              (click)="folderSource.set('gdrive')"
            >
              {{ 'INPUT_CARD.FOLDER_GDRIVE' | translate }}
            </button>
          </div>
          @if (folderSource() === 'local') {
            <els-folder-browser (picked)="pickLocal($event.path)" />
          } @else {
            <div class="flex gap-2">
              <input
                name="driveId"
                class="els-input flex-1 font-mono"
                [placeholder]="'INPUT_CARD.DRIVE_FOLDER_ID' | translate"
                [(ngModel)]="driveFolderId"
              />
              <button
                type="button"
                class="els-btn"
                [disabled]="!driveFolderId.trim()"
                (click)="pickDrive()"
              >
                {{ 'WIZARD.NEXT' | translate }}
              </button>
            </div>
          }
        }
      }

      <label class="flex flex-col gap-1">
        <span class="text-[var(--el-text-muted)]">{{
          'DIALOGS.ADD_ELEMENT_PROMPT' | translate
        }}</span>
        <div class="flex items-start gap-2">
          <textarea
            #promptArea
            name="prompt"
            rows="4"
            data-testid="element-prompt"
            class="els-input min-w-0 flex-1"
            [(ngModel)]="promptText"
            (ngModelChange)="promptQuery.set($event)"
            (input)="inputMode = 'text'"
          ></textarea>
          <els-voice-button [targetInput]="promptArea" (transcribed)="onVoice(promptArea.value)" />
        </div>
      </label>
      <els-similar-experience
        [query]="promptQuery()"
        [kinds]="['element_description', 'routine_prompt']"
        (apply)="applyExperience($event)"
      />
      <label class="flex flex-col gap-1">
        <span class="text-[var(--el-text-muted)]">{{ 'WIZARD.MODEL' | translate }}</span>
        <input
          name="model"
          class="els-input"
          [placeholder]="'WIZARD.MODEL_DEFAULT' | translate"
          [(ngModel)]="modelId"
        />
      </label>
      @if (errorText(); as message) {
        <p class="text-[var(--el-danger)]" role="alert">{{ message }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="gap-2">
      <button mat-button type="button" (click)="dialogRef.close()">
        {{ 'DIALOGS.CLOSE' | translate }}
      </button>
      <button
        mat-flat-button
        type="button"
        data-testid="element-create"
        [disabled]="!canSubmit()"
        (click)="submit()"
      >
        {{ 'DIALOGS.CREATE' | translate }}
      </button>
    </mat-dialog-actions>
  `,
})
export class AddElementDialogComponent {
  readonly dialogRef = inject(MatDialogRef<AddElementDialogComponent>);
  readonly data = inject<AddElementDialogData | null>(MAT_DIALOG_DATA, { optional: true });
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);

  readonly tabs = ['folder', 'agent'] as const;
  readonly kind = signal<ElementKind>(this.data?.kind ?? 'MANIPULATOR');
  readonly tab = signal<'folder' | 'agent'>(this.data?.promptText ? 'agent' : 'folder');
  readonly toggles = signal<readonly string[]>(TOGGLES[this.kind()]);
  readonly toggleValues = signal<Record<string, boolean>>({});
  readonly folderSource = signal<'local' | 'gdrive'>('local');
  readonly folder = signal<PickedFolder | null>(null);
  readonly submitting = signal(false);
  readonly errorText = signal('');
  promptText = this.data?.promptText ?? '';
  readonly promptQuery = signal(this.data?.promptText ?? '');
  inputMode: 'text' | 'voice' = 'text';
  driveFolderId = '';
  modelId = '';

  setKind(kind: ElementKind): void {
    this.kind.set(kind);
    this.toggles.set(TOGGLES[kind]);
    this.toggleValues.set({});
  }

  flip(toggle: string): void {
    this.toggleValues.update((values) => ({ ...values, [toggle]: !values[toggle] }));
  }

  onVoice(value: string): void {
    this.promptText = value;
    this.promptQuery.set(value);
    this.inputMode = 'voice';
  }

  applyExperience(text: string): void {
    this.promptText = text;
    this.promptQuery.set(text);
    this.inputMode = 'text';
  }

  pickLocal(path: string): void {
    this.folder.set({ provider: 'local', id: path, label: path, checkUrl: null });
  }

  pickDrive(): void {
    const id = this.driveFolderId.trim();
    this.folder.set({
      provider: 'gdrive',
      id,
      label: `Google Drive: ${id}`,
      checkUrl: `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`,
    });
  }

  canSubmit(): boolean {
    if (this.submitting() || !this.promptText.trim()) return false;
    return !(this.kind() === 'SOURCE' && this.tab() === 'folder' && !this.folder());
  }

  async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      const picked = this.kind() === 'SOURCE' && this.tab() === 'folder' ? this.folder() : null;
      // Выбранная папка — часть задачи агента (в AgentPrompt нет отдельного поля под неё).
      const folderLine = picked ? `\n\nПапка источника: ${picked.provider}:${picked.id}` : '';
      const modelId = this.modelId.trim();
      const toggles = this.toggleValues();
      const job = await this.api.createAgentJob({
        kind: 'CREATE_ELEMENT',
        elementKind: this.kind(),
        text: `${this.promptText.trim()}${folderLine}`,
        inputMode: this.inputMode,
        model: { agent: 'claude_cli', ...(modelId && { modelId }) },
        ...(Object.keys(toggles).length > 0 && { toggles }),
      });
      this.dialogRef.close(job.id);
      await this.router.navigate(['/jobs', job.id]);
    } catch (error) {
      this.errorText.set(apiErrorMessage(error));
    } finally {
      this.submitting.set(false);
    }
  }
}
