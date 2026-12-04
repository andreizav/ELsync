import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import type { ChatAccessMode, CliAgentView, CliChatAccess } from '@elsync/shared';
import { DEFAULT_CLI_CHAT_ACCESS, isChatCapableModelId } from '@elsync/shared/console-core';
import { orchestratorForChatTarget } from '@elsync/shared/orchestrator';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';
import { ConnectedModelsService } from '../../../core/connected-models.service';
import type { ModelOption } from './provider-models';

interface AccessRow {
  /** `modelId`; `''` — модель CLI по умолчанию. */
  modelId: string;
  label: string;
}

/**
 * Права моделей CLI-агента в чате: кому разрешён режим `/work` (правки в своей ветке-worktree),
 * а кому — только чтение. Сохраняется сразу при переключении.
 */
@Component({
  selector: 'els-cli-chat-access',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mt-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] p-2"
      data-testid="cli-chat-access"
      [attr.data-agent]="agent().type"
    >
      <div class="text-[11px] font-semibold">{{ 'SETTINGS.CLI.ACCESS_TITLE' | translate }}</div>
      <p class="mb-2 text-[11px] text-[var(--el-text-muted)]">
        {{ 'SETTINGS.CLI.ACCESS_HINT' | translate }}
      </p>
      <ul class="flex flex-col gap-1">
        <li class="flex items-center justify-between gap-2">
          <span class="text-[11px] text-[var(--el-text-muted)]">{{
            'SETTINGS.CLI.ACCESS_DEFAULT' | translate
          }}</span>
          <span
            class="inline-flex shrink-0 overflow-hidden rounded-full border border-[var(--el-border)]"
          >
            @for (mode of modes; track mode) {
              <button
                type="button"
                class="px-2 py-0.5 text-[10px]"
                [class.bg-[var(--el-danger)]]="access().default === mode && mode === 'work'"
                [class.bg-[var(--el-accent)]]="access().default === mode && mode === 'read'"
                [class.text-white]="access().default === mode"
                [attr.aria-pressed]="access().default === mode"
                [attr.data-testid]="'cli-access-default-' + mode"
                [disabled]="saving()"
                (click)="setDefault(mode)"
              >
                {{
                  (mode === 'work' ? 'SETTINGS.CLI.ACCESS_WORK' : 'SETTINGS.CLI.ACCESS_READ')
                    | translate
                }}
              </button>
            }
          </span>
        </li>
        @for (row of rows(); track row.modelId) {
          @let mode = modeFor(row.modelId);
          <li
            class="flex items-center justify-between gap-2"
            data-testid="cli-access-row"
            [attr.data-model]="row.modelId"
          >
            <span class="min-w-0 truncate font-mono text-[11px]">{{
              row.modelId ? row.label : ('SETTINGS.CLI.ACCESS_CLI_DEFAULT' | translate)
            }}</span>
            <span
              class="inline-flex shrink-0 overflow-hidden rounded-full border border-[var(--el-border)]"
            >
              @for (option of modes; track option) {
                <button
                  type="button"
                  class="px-2 py-0.5 text-[10px]"
                  [class.bg-[var(--el-danger)]]="mode === option && option === 'work'"
                  [class.bg-[var(--el-accent)]]="mode === option && option === 'read'"
                  [class.text-white]="mode === option"
                  [attr.aria-pressed]="mode === option"
                  [attr.data-testid]="'cli-access-' + option"
                  [disabled]="saving()"
                  (click)="setModel(row.modelId, option)"
                >
                  {{
                    (option === 'work' ? 'SETTINGS.CLI.ACCESS_WORK' : 'SETTINGS.CLI.ACCESS_READ')
                      | translate
                  }}
                </button>
              }
            </span>
          </li>
        }
      </ul>
      @if (error(); as text) {
        <p class="mt-1 text-[11px] text-[var(--el-danger)]" role="alert">{{ text }}</p>
      }
    </div>
  `,
})
export class CliChatAccessComponent {
  private readonly api = inject(ApiService);
  private readonly connectedModels = inject(ConnectedModelsService);

  readonly agent = input.required<CliAgentView>();
  /** Модели LM Studio / Ollama — для Claude CLI в режиме локальной модели. */
  readonly localModels = input<readonly ModelOption[]>([]);
  readonly saved = output<CliAgentView>();

  readonly modes: readonly ChatAccessMode[] = ['work', 'read'];
  readonly access = linkedSignal<CliChatAccess>(
    () => this.agent().chatAccess ?? DEFAULT_CLI_CHAT_ACCESS,
  );
  private readonly cliModels = signal<AccessRow[]>([]);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  readonly rows = computed<AccessRow[]>(() => {
    const agent = this.agent();
    const kind = agent.type === 'GEMINI_CLI' ? 'gemini_cli' : 'claude_cli';
    const local =
      agent.authMode === 'local_provider'
        ? this.localModels()
            .filter((m) => m.ref.providerId === agent.localProviderId)
            .map((m) => ({ modelId: m.ref.modelId, label: m.label }))
        : [];
    const providerMapped = this.connectedModels
      .options()
      .filter((opt) => {
        if (opt.target.type !== 'provider') return false;
        const choice = orchestratorForChatTarget(opt.target, opt.providerType);
        return choice.ok && choice.agent === kind;
      })
      .map((opt) => ({
        modelId: opt.target.type === 'provider' ? opt.target.modelId : '',
        label: opt.label,
      }))
      .filter((r) => r.modelId !== '');
    const seen = new Set<string>();
    return [{ modelId: '', label: '' }, ...this.cliModels(), ...local, ...providerMapped].filter(
      (row) => {
        if (seen.has(row.modelId)) return false;
        seen.add(row.modelId);
        return true;
      },
    );
  });

  constructor() {
    effect(() => {
      const id = this.agent().id;
      void this.api
        .listCliAgentModels(id)
        .then((models) =>
          this.cliModels.set(
            models
              .filter((m) => isChatCapableModelId(m.id))
              .map((m) => ({ modelId: m.id, label: m.displayName ?? m.id })),
          ),
        )
        .catch(() => this.cliModels.set([]));
    });
  }

  modeFor(modelId: string): ChatAccessMode {
    const access = this.access();
    return access.models[modelId] ?? access.default;
  }

  setDefault(mode: ChatAccessMode): Promise<void> {
    return this.save({ ...this.access(), default: mode });
  }

  setModel(modelId: string, mode: ChatAccessMode): Promise<void> {
    const current = this.access();
    // Совпадает с общим правилом — отдельное правило не нужно.
    const others = Object.entries(current.models).filter(([id]) => id !== modelId);
    const models = Object.fromEntries(
      mode === current.default ? others : [...others, [modelId, mode]],
    );
    return this.save({ ...current, models });
  }

  private async save(next: CliChatAccess): Promise<void> {
    const previous = this.access();
    this.access.set(next);
    this.saving.set(true);
    this.error.set(null);
    try {
      const updated = await this.api.updateCliAgent(this.agent().id, { chatAccess: next });
      this.saved.emit(updated);
      // Меню режима в чате берёт права из списка моделей.
      void this.connectedModels.refresh();
    } catch (error) {
      this.access.set(previous);
      this.error.set(apiErrorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }
}
