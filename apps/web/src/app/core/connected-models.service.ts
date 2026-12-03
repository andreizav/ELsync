import { Injectable, computed, inject, signal } from '@angular/core';
import type { ChatTarget, CliAgentType, ProviderModelInfo, ProviderType } from '@elsync/shared';
import { isChatCapableModelId } from '@elsync/shared/console-core';
import { TranslateService } from '@ngx-translate/core';
import { providerBadge } from '../features/settings/tabs/provider-models';
import { ApiService } from './api.service';

/** Модель/агент, к которому пульт может обратиться прямо сейчас. */
export interface ChatTargetOption {
  key: string;
  label: string;
  target: ChatTarget;
  /** Тип провайдера (для значка); у CLI-агентов — нет. */
  providerType?: ProviderType;
}

export function serializeChatTarget(target: ChatTarget): string {
  if (target.type === 'provider') return `provider:${target.providerId}:${target.modelId}`;
  return `cli:${target.agent}:${target.modelId ?? ''}`;
}

function cliAgentToKind(type: CliAgentType): 'claude_cli' | 'gemini_cli' {
  return type === 'GEMINI_CLI' ? 'gemini_cli' : 'claude_cli';
}

/**
 * Реально подключённые модели (V3-11a): только включённые провайдеры, чей `/models` ответил
 * прямо сейчас, только чат-модели (без эмбеддингов/STT/rerank) и CLI-агенты без проваленной
 * проверки. Никаких захардкоженных/демо-моделей: недоступный провайдер просто не попадает в список.
 */
@Injectable({ providedIn: 'root' })
export class ConnectedModelsService {
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);

  readonly options = signal<ChatTargetOption[]>([]);
  readonly loaded = signal(false);
  readonly count = computed(() => this.options().length);
  private inflight: Promise<void> | null = null;

  /** Повторные вызовы во время загрузки ждут один и тот же запрос. */
  refresh(): Promise<void> {
    this.inflight ??= this.load().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  ensureLoaded(): Promise<void> {
    return this.loaded() ? Promise.resolve() : this.refresh();
  }

  private async load(): Promise<void> {
    const options: ChatTargetOption[] = [];
    try {
      const [providers, cliAgents] = await Promise.all([
        this.api.listProviders().catch(() => []),
        this.api.listCliAgents().catch(() => []),
      ]);
      const enabled = providers.filter((p) => p.enabled);
      const modelLists = await Promise.all(
        enabled.map((p) =>
          this.api.listProviderModels(p.id).catch((): ProviderModelInfo[] | null => null),
        ),
      );
      const modelsByProvider = new Map<string, ProviderModelInfo[]>();
      enabled.forEach((provider, index) => {
        const models = (modelLists[index] ?? []).filter((m) => isChatCapableModelId(m.id));
        modelsByProvider.set(provider.id, models);
        const badge = providerBadge(provider.type);
        for (const model of models) {
          const target: ChatTarget = {
            type: 'provider',
            providerId: provider.id,
            modelId: model.id,
          };
          options.push({
            key: serializeChatTarget(target),
            label: `${badge}${provider.name}: ${model.displayName ?? model.id}`,
            target,
            providerType: provider.type,
          });
        }
      });

      for (const cli of cliAgents) {
        if (cli.lastCheckOk === false) continue;
        const agent = cliAgentToKind(cli.type);
        const target: ChatTarget = { type: 'cli', agent };
        options.push({
          key: serializeChatTarget(target),
          label: this.translate.instant('CHAT.TARGET_CLI_DEFAULT', { agent }),
          target,
        });

        // Claude CLI поверх LM Studio / Ollama: «руки» (worktree, FILE_WRITE) на локальной модели.
        const local =
          cli.authMode === 'local_provider'
            ? enabled.find((p) => p.id === cli.localProviderId)
            : undefined;
        if (local) {
          const badge = providerBadge(local.type);
          for (const model of modelsByProvider.get(local.id) ?? []) {
            const localTarget: ChatTarget = { type: 'cli', agent, modelId: model.id };
            options.push({
              key: serializeChatTarget(localTarget),
              label: this.translate.instant('CHAT.TARGET_CLI_LOCAL', {
                agent,
                model: `${badge}${model.displayName ?? model.id}`,
              }),
              target: localTarget,
              providerType: local.type,
            });
          }
        }
      }
    } finally {
      this.options.set(options);
      this.loaded.set(true);
    }
  }
}
