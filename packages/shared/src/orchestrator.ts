/**
 * V3-11c: выбор CLI-оркестратора по модели пульта. Отдельная точка входа
 * `@elsync/shared/orchestrator` — без zod и схем: её грузит только лениво загружаемая панель чата,
 * и код не попадает в начальный бандл web.
 */
import type { ChatTarget } from './chat.js';
import type { ProviderType } from './settings.js';

type InstructionOrchestrator = Extract<ChatTarget, { type: 'cli' }>['agent'];

/** Кому уходит инструкция «Отдать CLI-оркестратору» при выбранной в пульте модели (V3-11c). */
export type OrchestratorChoice =
  | {
      ok: true;
      agent: InstructionOrchestrator;
      modelId?: string;
      /** Claude CLI на локальной модели этого провайдера (LM Studio / Ollama). */
      localProviderId?: string;
    }
  | { ok: false; reason: 'NO_TARGET' | 'UNSUPPORTED_PROVIDER' };

/**
 * Инструкция уходит тому, кто выбран в списке моделей: CLI-агент — ему же; модель Anthropic —
 * Claude CLI с `--model`; модель Gemini — Gemini CLI с `-m`; локальная модель (LM Studio /
 * Ollama) — Claude CLI на этой модели. OpenAI-совместимые API CLI-оркестратор не запускает.
 */
export function orchestratorForChatTarget(
  target: ChatTarget | null | undefined,
  providerType?: ProviderType,
): OrchestratorChoice {
  if (!target) return { ok: false, reason: 'NO_TARGET' };
  if (target.type === 'cli') {
    return {
      ok: true,
      agent: target.agent,
      ...(target.modelId !== undefined && { modelId: target.modelId }),
    };
  }
  switch (providerType) {
    case 'ANTHROPIC':
      return { ok: true, agent: 'claude_cli', modelId: target.modelId };
    case 'GEMINI':
      return { ok: true, agent: 'gemini_cli', modelId: target.modelId };
    case 'LM_STUDIO':
    case 'OLLAMA':
      return {
        ok: true,
        agent: 'claude_cli',
        modelId: target.modelId,
        localProviderId: target.providerId,
      };
    default:
      return { ok: false, reason: 'UNSUPPORTED_PROVIDER' };
  }
}
