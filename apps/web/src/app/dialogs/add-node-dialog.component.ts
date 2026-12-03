import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import type { CliAgentView, NodeKind, ProviderModelInfo } from '@elsync/shared';
import { formatContextWindow, modelProfileFor, type ModelTier } from '@elsync/shared/console-core';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../core/api.service';
import { FolderBrowserComponent } from '../features/agent-job/folder-browser.component';
import { VoiceButtonComponent } from '../shared/voice-button/voice-button.component';
import { SimilarExperienceComponent } from '../shared/similar-experience/similar-experience.component';
import { apiErrorMessage } from '../core/api-error';

export interface AddNodeDialogData {
  kind?: NodeKind;
  promptText?: string;
}

interface PickedFolder {
  provider: 'local' | 'gdrive';
  id: string;
  label: string;
  /** Ссылка проверки: папка Drive или список первых файлов сервера. */
  checkUrl: string | null;
}

/** Переключатели диалога по виду узла (§14.4): «реактивный триггер», «сохранять тип входа». */
const TOGGLES: Record<NodeKind, readonly string[]> = {
  TRIGGER: ['reactiveTrigger'],
  ACTION: [],
  DESTINATION: ['preserveIncomingKind'],
};

/**
 * «+ Добавить узел» (§14.4): вид → переключатели → промпт с 🎙 → модель. Для Триггера —
 * вкладка «Папка» (сервер через браузер ФС или Google Drive) с путём и ссылкой проверки; вкладка
 * «Агент» — свободный промпт. Дальше — задача создания узла (worktree → карточки → публикация).
 */
@Component({
  selector: 'els-add-node-dialog',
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
      {{ 'DIALOGS.ADD_NODE_TITLE' | translate }}
    </h1>
    <mat-dialog-content class="flex min-w-96 flex-col gap-3 !pt-1 text-xs">
      <label class="flex flex-col gap-1">
        <span class="text-[var(--el-text-muted)]">{{ 'DIALOGS.ADD_NODE_KIND' | translate }}</span>
        <select
          name="kind"
          data-testid="node-kind"
          class="els-input"
          [ngModel]="kind()"
          (ngModelChange)="setKind($event)"
        >
          <option value="TRIGGER">{{ 'NODE_KIND.TRIGGER' | translate }}</option>
          <option value="ACTION">{{ 'NODE_KIND.ACTION' | translate }}</option>
          <option value="DESTINATION">{{ 'NODE_KIND.DESTINATION' | translate }}</option>
        </select>
      </label>

      @for (toggle of toggles(); track toggle) {
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            [checked]="toggleValues()[toggle] === true"
            (change)="flip(toggle)"
          />
          {{ 'ADD_NODE.TOGGLE.' + toggle | translate }}
        </label>
      }

      @if (kind() === 'TRIGGER') {
        <div class="flex gap-1" role="tablist">
          @for (item of tabs; track item) {
            <button
              type="button"
              role="tab"
              class="rounded px-2 py-0.5"
              [attr.data-testid]="'node-tab-' + item"
              [class.bg-[var(--el-accent)]]="tab() === item"
              [attr.aria-selected]="tab() === item"
              (click)="tab.set(item)"
            >
              {{ 'ADD_NODE.TAB_' + item.toUpperCase() | translate }}
            </button>
          }
        </div>
      }

      @if (kind() === 'TRIGGER' && tab() === 'folder') {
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
                {{ 'ADD_NODE.CHECK_LINK' | translate }}
              </a>
            }
            <button type="button" class="ml-2 underline" (click)="folder.set(null)">
              {{ 'ADD_NODE.CHANGE' | translate }}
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
        <span class="text-[var(--el-text-muted)]">{{ 'DIALOGS.ADD_NODE_PROMPT' | translate }}</span>
        <div class="flex items-start gap-2">
          <textarea
            #promptArea
            name="prompt"
            rows="4"
            data-testid="node-prompt"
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
      <div class="grid grid-cols-2 gap-2">
        <label class="flex flex-col gap-1">
          <span class="text-[var(--el-text-muted)]">{{ 'WIZARD.AGENT' | translate }}</span>
          <select
            name="agent"
            class="els-input"
            [ngModel]="agent()"
            (ngModelChange)="onAgentChange($event)"
          >
            @for (option of agentOptions(); track option) {
              <option [value]="option">{{ 'WIZARD.AGENT_' + option | translate }}</option>
            }
          </select>
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-[var(--el-text-muted)]">{{ 'WIZARD.MODEL' | translate }}</span>
          @if (currentCliModels().length > 0) {
            <select name="model" class="els-input" [(ngModel)]="modelId">
              <option value="">{{ 'WIZARD.MODEL_DEFAULT' | translate }}</option>
              @for (m of currentCliModels(); track m.id) {
                <option [value]="m.id">
                  {{ m.displayName ?? m.id }} · {{ 'CHAT.MODEL_TIER.' + tierOf(m.id) | translate }}
                  {{ m.contextWindow ? '· ' + ctx(m.contextWindow) : '' }}
                </option>
              }
            </select>
            <span
              class="text-[11px] leading-snug text-[var(--el-text-muted)]"
              data-testid="wizard-model-purpose"
              >{{
                'CHAT.MODEL_PURPOSE.' + (modelId ? tierOf(modelId) : 'default') | translate
              }}</span
            >
          } @else {
            <input
              name="model"
              class="els-input"
              [placeholder]="'WIZARD.MODEL_DEFAULT' | translate"
              [(ngModel)]="modelId"
            />
          }
        </label>
      </div>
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
        data-testid="node-create"
        [disabled]="!canSubmit()"
        (click)="submit()"
      >
        {{ 'DIALOGS.CREATE' | translate }}
      </button>
    </mat-dialog-actions>
  `,
})
export class AddNodeDialogComponent {
  readonly dialogRef = inject(MatDialogRef<AddNodeDialogComponent>);
  readonly data = inject<AddNodeDialogData | null>(MAT_DIALOG_DATA, { optional: true });
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);

  readonly tabs = ['folder', 'agent'] as const;
  readonly kind = signal<NodeKind>(this.data?.kind ?? 'ACTION');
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
  readonly agent = signal<'claude_cli' | 'gemini_cli'>('claude_cli');
  modelId = '';
  private readonly cliAgents = signal<CliAgentView[]>([]);
  private readonly modelsByAgent = signal<
    Partial<Record<'claude_cli' | 'gemini_cli', ProviderModelInfo[]>>
  >({});

  readonly agentOptions = computed<Array<'claude_cli' | 'gemini_cli'>>(() => {
    const kinds = new Set<'claude_cli' | 'gemini_cli'>(
      this.cliAgents().map((a) => (a.type === 'GEMINI_CLI' ? 'gemini_cli' : 'claude_cli')),
    );
    kinds.add('claude_cli');
    return [...kinds];
  });

  readonly currentCliModels = computed<ProviderModelInfo[]>(
    () => this.modelsByAgent()[this.agent()] ?? [],
  );

  constructor() {
    void this.loadCliAgentsAndModels();
  }

  tierOf(modelId: string): ModelTier {
    return modelProfileFor(modelId).tier;
  }

  ctx(tokens: number): string {
    return formatContextWindow(tokens);
  }

  onAgentChange(next: 'claude_cli' | 'gemini_cli'): void {
    this.agent.set(next);
    const list = this.modelsByAgent()[next] ?? [];
    if (this.modelId && !list.some((m) => m.id === this.modelId)) {
      this.modelId = '';
    }
  }

  private async loadCliAgentsAndModels(): Promise<void> {
    try {
      const agents = await this.api.listCliAgents();
      this.cliAgents.set(agents);
      const preferred = agents.find((a) => a.isDefault);
      if (preferred) {
        this.agent.set(preferred.type === 'GEMINI_CLI' ? 'gemini_cli' : 'claude_cli');
      }
      const entries = await Promise.all(
        agents
          .filter((a) => a.lastCheckOk !== false)
          .map(
            async (a) =>
              [
                a.type === 'GEMINI_CLI' ? ('gemini_cli' as const) : ('claude_cli' as const),
                await this.api.listCliAgentModels(a.id).catch(() => []),
              ] as const,
          ),
      );
      this.modelsByAgent.set(Object.fromEntries(entries));
    } catch {
      // игнорируем при недоступности сервера
    }
  }

  setKind(kind: NodeKind): void {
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
    return !(this.kind() === 'TRIGGER' && this.tab() === 'folder' && !this.folder());
  }

  async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      const picked = this.kind() === 'TRIGGER' && this.tab() === 'folder' ? this.folder() : null;
      // Выбранная папка — часть задачи агента (в AgentPrompt нет отдельного поля под неё).
      const folderLine = picked ? `\n\nПапка триггера: ${picked.provider}:${picked.id}` : '';
      const modelId = this.modelId.trim();
      const toggles = this.toggleValues();
      const job = await this.api.createAgentJob({
        kind: 'CREATE_NODE',
        nodeKind: this.kind(),
        text: `${this.promptText.trim()}${folderLine}`,
        inputMode: this.inputMode,
        model: { agent: this.agent(), ...(modelId && { modelId }) },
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
