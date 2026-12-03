import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import type {
  CliAgentView,
  ExecutionMode,
  FolderTreeNode,
  ProviderModelInfo,
} from '@elsync/shared';
import { formatContextWindow, modelProfileFor, type ModelTier } from '@elsync/shared/console-core';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../core/api.service';
import { ShellStoreService } from '../core/shell-store.service';
import { VoiceButtonComponent } from '../shared/voice-button/voice-button.component';
import { SimilarExperienceComponent } from '../shared/similar-experience/similar-experience.component';
import { apiErrorMessage } from '../core/api-error';

export interface CreateWorkflowDialogData {
  folderId?: string;
  promptText?: string;
  title?: string;
  executionMode?: ExecutionMode;
}

type CliAgentKind = 'claude_cli' | 'gemini_cli';

function cliKind(agent: CliAgentView): CliAgentKind {
  return agent.type === 'GEMINI_CLI' ? 'gemini_cli' : 'claude_cli';
}

/**
 * Мастер «+ Создать сценарий», Этап 1 (§14.3): папка → название (опционально) и промпт с 🎙 →
 * агент/модель → режим выполнения → «Собрать» (`POST /agent-jobs`, `CREATE_ROUTINE`).
 * Экран сборки и Этап 2 (DEMO) — в рабочей области сценария. «Пустой сценарий» — ручной режим.
 */
@Component({
  selector: 'els-create-workflow-dialog',
  imports: [
    FormsModule,
    MatButtonModule,
    MatDialogModule,
    TranslatePipe,
    VoiceButtonComponent,
    SimilarExperienceComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title class="!text-base !font-semibold !text-[var(--el-text)]">
      {{ 'WIZARD.TITLE' | translate }}
    </h1>
    <form (ngSubmit)="submit()">
      <mat-dialog-content class="flex min-w-96 flex-col gap-3 !pt-1 text-xs">
        <ol class="flex gap-3 text-[11px] text-[var(--el-text-muted)]">
          <li [class.text-[var(--el-accent)]]="step() === 1">
            1. {{ 'WIZARD.STEP_FOLDER' | translate }}
          </li>
          <li [class.text-[var(--el-accent)]]="step() === 2">
            2. {{ 'WIZARD.STEP_PROMPT' | translate }}
          </li>
        </ol>

        @if (step() === 1) {
          <label class="flex flex-col gap-1">
            <span class="text-[var(--el-text-muted)]">{{ 'WIZARD.FOLDER' | translate }}</span>
            <select
              name="folder"
              data-testid="wizard-folder"
              class="els-input"
              [(ngModel)]="folderId"
            >
              @for (folder of flatFolders(); track folder.id) {
                <option [value]="folder.id">{{ folder.name }}</option>
              }
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[var(--el-text-muted)]">{{ 'WIZARD.NEW_FOLDER' | translate }}</span>
            <div class="flex gap-2">
              <input name="newFolder" class="els-input flex-1" [(ngModel)]="newFolderName" />
              <button
                type="button"
                class="els-btn"
                [disabled]="!newFolderName.trim()"
                (click)="createFolder()"
              >
                {{ 'DIALOGS.CREATE' | translate }}
              </button>
            </div>
          </label>
        } @else {
          <label class="flex flex-col gap-1">
            <span class="text-[var(--el-text-muted)]">{{ 'WIZARD.NAME' | translate }}</span>
            <input
              name="name"
              data-testid="wizard-name"
              class="els-input"
              [placeholder]="'WIZARD.NAME_HINT' | translate"
              [(ngModel)]="name"
            />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[var(--el-text-muted)]">{{ 'WIZARD.PROMPT' | translate }}</span>
            <div class="flex items-start gap-2">
              <textarea
                #promptArea
                name="prompt"
                rows="6"
                data-testid="wizard-prompt"
                class="els-input min-w-0 flex-1"
                [placeholder]="'WIZARD.PROMPT_HINT' | translate"
                [(ngModel)]="promptText"
                (ngModelChange)="promptQuery.set($event)"
                (input)="inputMode = 'text'"
              ></textarea>
              <els-voice-button
                [targetInput]="promptArea"
                (transcribed)="onVoice(promptArea.value)"
              />
            </div>
          </label>
          <els-similar-experience
            [query]="promptQuery()"
            [kinds]="['routine_prompt', 'routine_architecture']"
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
                      {{ m.displayName ?? m.id }} ·
                      {{ 'CHAT.MODEL_TIER.' + tierOf(m.id) | translate }}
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
          <fieldset class="flex gap-3">
            <legend class="mb-1 text-[var(--el-text-muted)]">
              {{ 'WIZARD.EXECUTION_MODE' | translate }}
            </legend>
            <label class="flex items-center gap-1">
              <input type="radio" name="mode" value="auto" [(ngModel)]="executionMode" />
              {{ 'WIZARD.MODE_AUTO' | translate }}
            </label>
            <label class="flex items-center gap-1">
              <input type="radio" name="mode" value="step_confirm" [(ngModel)]="executionMode" />
              {{ 'WIZARD.MODE_STEP_CONFIRM' | translate }}
            </label>
          </fieldset>
          <label class="flex items-center gap-2 text-[var(--el-text-muted)]">
            <input type="checkbox" name="empty" [(ngModel)]="emptyWorkflow" />
            {{ 'WIZARD.EMPTY_WORKFLOW' | translate }}
          </label>
        }
        @if (errorText(); as message) {
          <p class="text-[var(--el-danger)]" role="alert">{{ message }}</p>
        }
      </mat-dialog-content>
      <mat-dialog-actions align="end" class="gap-2">
        <button mat-button type="button" (click)="dialogRef.close()">
          {{ 'DIALOGS.CANCEL' | translate }}
        </button>
        @if (step() === 1) {
          <button
            mat-flat-button
            type="button"
            data-testid="wizard-next"
            [disabled]="!folderId"
            (click)="step.set(2)"
          >
            {{ 'WIZARD.NEXT' | translate }}
          </button>
        } @else {
          <button mat-button type="button" (click)="step.set(1)">
            {{ 'WIZARD.BACK' | translate }}
          </button>
          <button
            mat-flat-button
            type="submit"
            data-testid="wizard-build"
            [disabled]="!canSubmit()"
          >
            {{ (emptyWorkflow ? 'DIALOGS.CREATE' : 'WIZARD.BUILD') | translate }}
          </button>
        }
      </mat-dialog-actions>
    </form>
  `,
})
export class CreateWorkflowDialogComponent {
  readonly dialogRef = inject(MatDialogRef<CreateWorkflowDialogComponent>);
  readonly data = inject<CreateWorkflowDialogData | null>(MAT_DIALOG_DATA, { optional: true });
  private readonly api = inject(ApiService);
  private readonly store = inject(ShellStoreService);
  private readonly router = inject(Router);

  /** Из черновика чата папка уже известна — сразу шаг промпта. */
  readonly step = signal<1 | 2>(this.data?.folderId && this.data.promptText ? 2 : 1);
  name = this.data?.title ?? '';
  folderId = this.data?.folderId ?? this.store.folders()[0]?.id ?? '';
  newFolderName = '';
  promptText = this.data?.promptText ?? '';
  readonly promptQuery = signal(this.data?.promptText ?? '');
  inputMode: 'text' | 'voice' = 'text';
  executionMode: ExecutionMode = this.data?.executionMode ?? 'auto';
  readonly agent = signal<CliAgentKind>('claude_cli');
  modelId = '';
  emptyWorkflow = false;
  readonly submitting = signal(false);
  readonly errorText = signal('');
  private readonly cliAgents = signal<CliAgentView[]>([]);
  private readonly modelsByAgent = signal<Partial<Record<CliAgentKind, ProviderModelInfo[]>>>({});

  readonly agentOptions = computed<CliAgentKind[]>(() => {
    const kinds = new Set(this.cliAgents().map(cliKind));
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

  onAgentChange(next: CliAgentKind): void {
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
      if (preferred) this.agent.set(cliKind(preferred));
      const entries = await Promise.all(
        agents
          .filter((a) => a.lastCheckOk !== false)
          .map(
            async (a) =>
              [cliKind(a), await this.api.listCliAgentModels(a.id).catch(() => [])] as const,
          ),
      );
      this.modelsByAgent.set(Object.fromEntries(entries));
    } catch {
      // игнорируем при недоступности сервера
    }
  }

  flatFolders(): FolderTreeNode[] {
    const out: FolderTreeNode[] = [];
    const walk = (nodes: FolderTreeNode[]): void => {
      for (const node of nodes) {
        out.push(node);
        walk(node.children);
      }
    };
    walk(this.store.folders());
    return out;
  }

  canSubmit(): boolean {
    if (this.submitting() || !this.folderId) return false;
    return this.emptyWorkflow ? this.name.trim().length > 0 : this.promptText.trim().length > 0;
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

  async createFolder(): Promise<void> {
    try {
      const folder = await this.api.createFolder({ name: this.newFolderName.trim() });
      await this.store.refreshTree();
      this.folderId = folder.id;
      this.newFolderName = '';
    } catch (error) {
      this.errorText.set(apiErrorMessage(error));
    }
  }

  async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.submitting.set(true);
    this.errorText.set('');
    try {
      const workflowId = this.emptyWorkflow ? await this.createEmpty() : await this.startBuild();
      await this.store.refreshTree();
      this.dialogRef.close(workflowId);
      await this.router.navigate(['/workflows', workflowId]);
    } catch (error) {
      this.errorText.set(apiErrorMessage(error));
    } finally {
      this.submitting.set(false);
    }
  }

  private async createEmpty(): Promise<string> {
    const detail = await this.api.createWorkflow({
      folderId: this.folderId,
      name: this.name.trim(),
      executionMode: this.executionMode,
      concurrency: 1,
      priority: 0,
    });
    return detail.workflow.id;
  }

  /** Агент создаёт DRAFT-сценарий и worktree; название и режим задаются сразу, если указаны. */
  private async startBuild(): Promise<string> {
    const modelId = this.modelId.trim();
    const job = await this.api.createAgentJob({
      kind: 'CREATE_WORKFLOW',
      text: this.promptText.trim(),
      inputMode: this.inputMode,
      folderId: this.folderId,
      model: { agent: this.agent(), ...(modelId && { modelId }) },
    });
    const workflowId = job.prompt.workflowId ?? job.prompt.routineId;
    if (!workflowId) throw new Error('сервер не вернул сценарий задачи');
    const name = this.name.trim();
    if (name || this.executionMode !== 'auto') {
      await this.api.updateWorkflow(workflowId, {
        ...(name && { name }),
        executionMode: this.executionMode,
      });
    }
    return workflowId;
  }
}
