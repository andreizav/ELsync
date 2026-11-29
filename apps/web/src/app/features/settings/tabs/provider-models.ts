import type { AiProvider, ModelRef } from '@elsync/shared';
import type { ApiService } from '../../../core/api.service';

export interface ModelOption {
  key: string;
  label: string;
  ref: ModelRef;
  provider: AiProvider;
}

export function modelKey(ref: Pick<ModelRef, 'providerId' | 'modelId'>): string {
  return `${ref.providerId}::${ref.modelId}`;
}

/** Модели включённых провайдеров — только из списка провайдера (§11.2), без захардкоженных id. */
export async function loadModelOptions(api: ApiService): Promise<ModelOption[]> {
  const providers = (await api.listProviders()).filter((p) => p.enabled);
  const lists = await Promise.all(
    providers.map((provider) =>
      api
        .listProviderModels(provider.id)
        .then((models) => models.map((model) => ({ provider, model })))
        .catch(() => []),
    ),
  );
  return lists.flat().map(({ provider, model }) => {
    const ref: ModelRef = { providerId: provider.id, modelId: model.id };
    return {
      key: modelKey(ref),
      label: `${provider.name}: ${model.displayName ?? model.id}`,
      ref,
      provider,
    };
  });
}
