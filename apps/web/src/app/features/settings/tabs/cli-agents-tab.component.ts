import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { CLI_LOCAL_PROVIDER_TYPES, type CliAgentView } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';
import { CliChatAccessComponent } from './cli-chat-access.component';
import { loadModelOptions, modelKey, type ModelOption } from './provider-models';

const LOCAL_TYPES: readonly string[] = CLI_LOCAL_PROVIDER_TYPES;

/** CLI-агенты (§10.2): обнаруженные бинарии, версия, проверка тестовым запросом, выбор по умолчанию. */
@Component({
  selector: 'els-cli-agents-tab',
  imports: [TranslatePipe, CliChatAccessComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="overflow-x-auto">
      <table class="w-full text-xs">
        <thead class="text-left text-[var(--el-text-muted)]">
          <tr>
            <th class="py-1">{{ 'SETTINGS.CLI.TYPE' | translate }}</th>
            <th>{{ 'SETTINGS.CLI.BIN' | translate }}</th>
            <th>{{ 'SETTINGS.CLI.VERSION' | translate }}</th>
            <th>{{ 'SETTINGS.CLI.AUTH' | translate }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          @for (agent of agents(); track agent.id) {
            <tr class="border-t border-[var(--el-border)]">
              <td class="py-1.5">
                {{ agent.type }}
                @if (agent.isDefault) {
                  <span class="text-[var(--el-success)]">★</span>
                }
              </td>
              <td class="font-mono break-all pr-2">{{ agent.binPath }}</td>
              <td class="font-mono pr-2">{{ agent.version ?? '—' }}</td>
              <td>
                <select
                  class="els-input"
                  [value]="agent.authMode"
                  (change)="setAuth(agent, $any($event.target).value)"
                >
                  <option value="subscription_login">
                    {{ 'SETTINGS.CLI.AUTH_SUBSCRIPTION' | translate }}
                  </option>
                  <option value="api_key">{{ 'SETTINGS.CLI.AUTH_API_KEY' | translate }}</option>
                  @if (agent.type === 'CLAUDE_CLI') {
                    <option value="local_provider" [disabled]="localModels().length === 0">
                      {{ 'SETTINGS.CLI.AUTH_LOCAL' | translate }}
                    </option>
                  }
                </select>
                @if (agent.authMode === 'local_provider') {
                  <select
                    class="els-input mt-1 block w-full max-w-64"
                    data-testid="cli-local-model"
                    [value]="agentModelKey(agent)"
                    (change)="setLocalModel(agent, $any($event.target).value)"
                  >
                    @for (option of localModels(); track option.key) {
                      <option [value]="option.key">{{ option.label }}</option>
                    } @empty {
                      <option value="" disabled>
                        {{ 'SETTINGS.CLI.NO_LOCAL_MODELS' | translate }}
                      </option>
                    }
                  </select>
                }
              </td>
              <td class="whitespace-nowrap text-right">
                <button type="button" class="els-btn" (click)="check(agent)">
                  {{ 'SETTINGS.PROVIDERS.CHECK' | translate }}
                </button>
                @if (!agent.isDefault) {
                  <button type="button" class="els-btn ml-1" (click)="makeDefault(agent)">
                    {{ 'SETTINGS.CLI.MAKE_DEFAULT' | translate }}
                  </button>
                }
              </td>
            </tr>
            <tr>
              <td colspan="5" class="pb-2">
                <els-cli-chat-access
                  [agent]="agent"
                  [localModels]="localModels()"
                  (saved)="onAccessSaved($event)"
                />
              </td>
            </tr>
            @if (agent.lastCheckOutput) {
              <tr>
                <td colspan="5">
                  <pre class="overflow-x-auto text-[11px] text-[var(--el-text-muted)]">{{
                    agent.lastCheckOutput
                  }}</pre>
                </td>
              </tr>
            }
          } @empty {
            <tr>
              <td colspan="5" class="py-2 text-[var(--el-text-muted)]">
                {{ 'SETTINGS.CLI.EMPTY' | translate }}
              </td>
            </tr>
          }
        </tbody>
      </table>
    </div>
    @if (message(); as text) {
      <p class="mt-2 text-xs text-[var(--el-danger)]" role="alert">{{ text }}</p>
    }
  `,
})
export class CliAgentsTabComponent {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);
  readonly agents = signal<CliAgentView[]>([]);
  /** Модели подключённых LM Studio / Ollama — кандидаты в оркестратор Claude CLI. */
  readonly localModels = signal<ModelOption[]>([]);
  readonly message = signal<string | null>(null);

  constructor() {
    void this.reload();
    void this.loadLocalModels();
  }

  async reload(): Promise<void> {
    this.agents.set(await this.api.listCliAgents().catch(() => []));
  }

  async loadLocalModels(): Promise<void> {
    const options = await loadModelOptions(this.api).catch(() => []);
    this.localModels.set(options.filter((o) => LOCAL_TYPES.includes(o.provider.type)));
  }

  agentModelKey(agent: CliAgentView): string {
    return agent.localProviderId && agent.localModelId
      ? modelKey({ providerId: agent.localProviderId, modelId: agent.localModelId })
      : '';
  }

  setLocalModel(agent: CliAgentView, key: string): Promise<void> {
    const option = this.localModels().find((o) => o.key === key);
    if (!option) return Promise.resolve();
    return this.act(() =>
      this.api.updateCliAgent(agent.id, {
        authMode: 'local_provider',
        localProviderId: option.ref.providerId,
        localModelId: option.ref.modelId,
      }),
    );
  }

  onAccessSaved(updated: CliAgentView): void {
    this.agents.update((all) => all.map((a) => (a.id === updated.id ? updated : a)));
  }

  check(agent: CliAgentView): Promise<void> {
    return this.act(() => this.api.checkCliAgent(agent.id));
  }

  makeDefault(agent: CliAgentView): Promise<void> {
    return this.act(() => this.api.updateCliAgent(agent.id, { isDefault: true }));
  }

  setAuth(agent: CliAgentView, authMode: CliAgentView['authMode']): Promise<void> {
    if (authMode === 'local_provider') {
      // Режим без модели бессмысленен: сразу берём сохранённую или первую доступную.
      const key = this.agentModelKey(agent) || this.localModels()[0]?.key;
      if (!key) {
        this.message.set(this.translate.instant('SETTINGS.CLI.NO_LOCAL_MODELS'));
        return Promise.resolve();
      }
      return this.setLocalModel(agent, key);
    }
    return this.act(() => this.api.updateCliAgent(agent.id, { authMode }));
  }

  private async act(action: () => Promise<unknown>): Promise<void> {
    this.message.set(null);
    try {
      await action();
      await this.reload();
    } catch (error) {
      this.message.set(apiErrorMessage(error));
    }
  }
}
