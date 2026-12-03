import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ModelProfile, ModelPurpose } from '@elsync/shared';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../../core/api.service';
import { apiErrorMessage } from '../../../core/api-error';
import { loadModelOptions, modelKey, type ModelOption } from './provider-models';
import { LocalProvidersBannerComponent } from '../local-providers-banner.component';

const PURPOSES: readonly ModelPurpose[] = [
  'routine_build',
  'element_runtime',
  'alert_resolver',
  'stt_postprocess',
  'subagent_tier1',
  'subagent_tier2',
];

interface ProfileDraft {
  purpose: ModelPurpose;
  primary: string;
  fallback1: string;
  fallback2: string;
}

/** Профили моделей (§11.2): основная → fallback по назначениям; выбор только из списка провайдера. */
@Component({
  selector: 'els-models-tab',
  imports: [FormsModule, TranslatePipe, LocalProvidersBannerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <els-local-providers-banner (connected)="reload()" />
    @if (options().length === 0) {
      <p class="text-xs text-[var(--el-text-muted)]">
        {{ 'SETTINGS.MODELS.NO_MODELS' | translate }}
      </p>
    }
    <div class="flex flex-col gap-3 text-xs">
      @for (draft of drafts(); track draft.purpose) {
        <form
          class="grid grid-cols-1 items-end gap-2 md:grid-cols-5"
          [attr.data-purpose]="draft.purpose"
          (ngSubmit)="save(draft)"
        >
          <div class="font-semibold">
            {{ 'SETTINGS.MODELS.PURPOSE.' + draft.purpose | translate }}
          </div>
          @for (field of fields; track field) {
            <label class="flex flex-col gap-1">
              <span class="text-[var(--el-text-muted)]">{{
                'SETTINGS.MODELS.' + field.toUpperCase() | translate
              }}</span>
              <select class="els-input" [name]="draft.purpose + field" [(ngModel)]="draft[field]">
                <option value="">{{ 'SETTINGS.MODELS.NOT_SET' | translate }}</option>
                @for (option of options(); track option.key) {
                  <option [value]="option.key">{{ option.label }}</option>
                }
              </select>
            </label>
          }
          <button type="submit" class="els-btn-primary">{{ 'SETTINGS.SAVE' | translate }}</button>
        </form>
      }
    </div>
    @if (message(); as text) {
      <p class="mt-2 text-xs text-[var(--el-danger)]" role="alert">{{ text }}</p>
    }
  `,
})
export class ModelsTabComponent {
  private readonly api = inject(ApiService);
  readonly fields = ['primary', 'fallback1', 'fallback2'] as const;
  readonly options = signal<ModelOption[]>([]);
  readonly drafts = signal<ProfileDraft[]>([]);
  readonly message = signal<string | null>(null);

  constructor() {
    void this.reload();
  }

  async reload(): Promise<void> {
    const [options, profiles] = await Promise.all([
      loadModelOptions(this.api),
      this.api.listModelProfiles().catch((): ModelProfile[] => []),
    ]);
    this.options.set(options);
    const byPurpose = new Map(profiles.map((p) => [p.purpose, p]));
    this.drafts.set(
      PURPOSES.map((purpose) => {
        const profile = byPurpose.get(purpose);
        const fallbacks = profile?.fallbacks ?? [];
        return {
          purpose,
          primary: profile?.primary ? modelKey(profile.primary) : '',
          fallback1: fallbacks[0] ? modelKey(fallbacks[0]) : '',
          fallback2: fallbacks[1] ? modelKey(fallbacks[1]) : '',
        };
      }),
    );
  }

  async save(draft: ProfileDraft): Promise<void> {
    const refOf = (key: string) => this.options().find((o) => o.key === key)?.ref ?? null;
    const fallbacks = [draft.fallback1, draft.fallback2]
      .map(refOf)
      .filter((ref): ref is NonNullable<typeof ref> => ref !== null);
    this.message.set(null);
    try {
      await this.api.putModelProfile(draft.purpose, { primary: refOf(draft.primary), fallbacks });
    } catch (error) {
      this.message.set(apiErrorMessage(error));
    }
  }
}
