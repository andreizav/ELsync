import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { CliAgentView } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';

/** CLI-агенты (§10.2): обнаруженные бинарии, версия, проверка тестовым запросом, выбор по умолчанию. */
@Component({
  selector: 'els-cli-agents-tab',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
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
            <td class="font-mono">{{ agent.binPath }}</td>
            <td class="font-mono">{{ agent.version ?? '—' }}</td>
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
              </select>
            </td>
            <td class="text-right">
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
    @if (message(); as text) {
      <p class="mt-2 text-xs text-[var(--el-danger)]" role="alert">{{ text }}</p>
    }
  `,
})
export class CliAgentsTabComponent {
  private readonly api = inject(ApiService);
  readonly agents = signal<CliAgentView[]>([]);
  readonly message = signal<string | null>(null);

  constructor() {
    void this.reload();
  }

  async reload(): Promise<void> {
    this.agents.set(await this.api.listCliAgents().catch(() => []));
  }

  check(agent: CliAgentView): Promise<void> {
    return this.act(() => this.api.checkCliAgent(agent.id));
  }

  makeDefault(agent: CliAgentView): Promise<void> {
    return this.act(() => this.api.updateCliAgent(agent.id, { isDefault: true }));
  }

  setAuth(agent: CliAgentView, authMode: CliAgentView['authMode']): Promise<void> {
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
